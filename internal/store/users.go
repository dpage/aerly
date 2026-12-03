package store

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrNotFound = errors.New("not found")
	// ErrNotSplittable is returned when a split is asked of a plan that has only
	// one live part (nothing to separate) or whose type isn't
	// link/split-eligible (only flights and trains hold multi-leg bookings).
	ErrNotSplittable   = errors.New("plan is not splittable")
	ErrAddressTaken    = errors.New("address already registered")
	ErrAlreadyVerified = errors.New("address already verified")
	ErrNotVerified     = errors.New("address not verified")
	ErrUsernameTaken   = errors.New("username already registered")
	// ErrInvalidZone is returned when a part's time zone is not a loadable IANA
	// name, or its zone source is unrecognised or contradicts the zone.
	ErrInvalidZone = errors.New("invalid time zone")
	// ErrLastOwner is returned when removing a trip member would leave the trip
	// with no owner, locking out non-superuser management of it.
	ErrLastOwner = errors.New("cannot remove the last owner of the trip")
	// ErrNotImplemented is returned by store methods whose bodies are stubbed
	// out in the Wave 0a foundation and filled in by later feature waves.
	ErrNotImplemented = errors.New("not implemented")
)

const userColumns = `id, username, name, avatar_url,
	is_superuser, is_active, last_login_at, created_at, updated_at, home_address, session_version,
	paper_size, hide_explore, hide_maps, home_lat, home_lon, home_tz, ride_services, hidden_map_services`

func scanUser(row pgx.Row) (*User, error) {
	var u User
	if err := row.Scan(
		&u.ID, &u.Username, &u.Name, &u.AvatarURL,
		&u.IsSuperuser, &u.IsActive, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.HomeAddress,
		&u.SessionVersion, &u.PaperSize, &u.HideExplore, &u.HideMaps, &u.HomeLat, &u.HomeLon, &u.HomeTZ, &u.RideServices, &u.HiddenMapServices,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &u, nil
}

func (s *Store) UserByID(ctx context.Context, id int64) (*User, error) {
	return scanUser(s.pool.QueryRow(ctx,
		`SELECT `+userColumns+` FROM users WHERE id = $1`, id))
}

// UsersByIDs fetches users by id in one query, keyed by id. Missing ids are
// simply absent from the map. An empty input returns an empty map.
func (s *Store) UsersByIDs(ctx context.Context, ids []int64) (map[int64]*User, error) {
	out := map[int64]*User{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx, `SELECT `+userColumns+` FROM users WHERE id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out[u.ID] = u
	}
	return out, rows.Err()
}

// UserByIdentity looks up a user via a linked external identity. Returns
// ErrNotFound when no row matches (provider, providerUserID).
func (s *Store) UserByIdentity(ctx context.Context, provider, providerUserID string) (*User, error) {
	return scanUser(s.pool.QueryRow(ctx, `
		SELECT `+prefixed(userColumns, "u.")+`
		FROM users u
		JOIN user_identities i ON i.user_id = u.id
		WHERE i.provider = $1 AND i.provider_user_id = $2`,
		provider, providerUserID))
}

func (s *Store) UserByUsername(ctx context.Context, username string) (*User, error) {
	return scanUser(s.pool.QueryRow(ctx,
		`SELECT `+userColumns+` FROM users WHERE lower(username) = lower($1)`, username))
}

// ListUsers returns all users ordered by username (case-insensitive).
func (s *Store) ListUsers(ctx context.Context) ([]*User, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+userColumns+` FROM users ORDER BY lower(username)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*User
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// InvitePayload is the input for InviteUser (superuser pre-creating a row).
type InvitePayload struct {
	Username    string
	Name        string
	IsSuperuser bool
}

func (s *Store) InviteUser(ctx context.Context, in InvitePayload) (*User, error) {
	username := strings.TrimSpace(in.Username)
	if username == "" {
		return nil, errors.New("username required")
	}
	u, err := scanUser(s.pool.QueryRow(ctx, `
		INSERT INTO users (username, name, is_superuser, is_active)
		VALUES ($1, $2, $3, TRUE)
		RETURNING `+userColumns,
		username, in.Name, in.IsSuperuser))
	if err != nil {
		// Surface the unique-violation on lower(username) as ErrUsernameTaken
		// so the handler can return a clean 409 rather than leaking pg
		// internals to the API client.
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, ErrUsernameTaken
		}
		return nil, err
	}
	return u, nil
}

type UpdateUserPayload struct {
	Name        *string
	IsSuperuser *bool
	IsActive    *bool
	HomeAddress *string
	// PaperSize, when non-nil, sets the PDF itinerary page size. The DB CHECK
	// constraint rejects anything other than "a4"/"letter"; the handler
	// validates first so a bad value is a clean 400 rather than a 500.
	PaperSize *string
	// HideExplore / HideMaps, when non-nil, toggle the user's feature-hiding
	// preferences.
	HideExplore *bool
	HideMaps    *bool
	// SetHome, when true, writes HomeLat/HomeLon verbatim (each may be nil to
	// clear the pin). When false the home coordinates are left unchanged — this
	// two-field pattern is needed because a plain COALESCE can't distinguish
	// "leave alone" from "clear to NULL".
	SetHome bool
	HomeLat *float64
	HomeLon *float64
	// HomeTZ, when non-nil, sets the user's home IANA zone; "" clears it.
	// The handler validates it.
	HomeTZ *string
	// RideServices, when non-nil, replaces the user's ride-service list; an
	// empty non-nil slice clears it. The handler validates the keys.
	RideServices []string
	// HiddenMapServices, when non-nil, replaces the user's hidden maps apps;
	// an empty non-nil slice shows them all again. The handler validates it.
	HiddenMapServices []string
}

func (s *Store) UpdateUser(ctx context.Context, id int64, in UpdateUserPayload) (*User, error) {
	return scanUser(s.pool.QueryRow(ctx, `
		UPDATE users SET
			name = COALESCE($2, name),
			is_superuser = COALESCE($3, is_superuser),
			is_active = COALESCE($4, is_active),
			home_address = COALESCE($5, home_address),
			paper_size = COALESCE($6, paper_size),
			hide_explore = COALESCE($7, hide_explore),
			hide_maps = COALESCE($8, hide_maps),
			home_lat = CASE WHEN $9 THEN $10 ELSE home_lat END,
			home_lon = CASE WHEN $9 THEN $11 ELSE home_lon END,
			home_tz = COALESCE($12, home_tz),
			ride_services = COALESCE($13::text[], ride_services),
			hidden_map_services = COALESCE($14::text[], hidden_map_services),
			updated_at = NOW()
		WHERE id = $1
		RETURNING `+userColumns,
		id, in.Name, in.IsSuperuser, in.IsActive, in.HomeAddress, in.PaperSize,
		in.HideExplore, in.HideMaps, in.SetHome, in.HomeLat, in.HomeLon, in.HomeTZ, in.RideServices, in.HiddenMapServices))
}

func (s *Store) DeleteUser(ctx context.Context, id int64) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// BumpSessionVersion increments the user's session epoch, invalidating every
// session cookie previously issued for them (each carries the version it was
// minted at; the auth middleware rejects a mismatch). This is the stateless
// "sign out of all sessions" / forced-logout primitive — no server-side session
// store to share across instances. Returns ErrNotFound for an unknown user.
func (s *Store) BumpSessionVersion(ctx context.Context, id int64) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE users SET session_version = session_version + 1, updated_at = NOW() WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// CountUsers returns the total number of users (used for bootstrap detection).
func (s *Store) CountUsers(ctx context.Context) (int64, error) {
	var n int64
	err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users`).Scan(&n)
	return n, err
}

// IdentitiesByUser returns every linked external identity for a user, ordered
// by provider name. Used by /api/me to render the "linked accounts" UI.
func (s *Store) IdentitiesByUser(ctx context.Context, userID int64) ([]*UserIdentity, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, user_id, provider, provider_user_id, created_at, last_used_at
		FROM user_identities
		WHERE user_id = $1
		ORDER BY provider`,
		userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*UserIdentity
	for rows.Next() {
		var i UserIdentity
		if err := rows.Scan(&i.ID, &i.UserID, &i.Provider, &i.ProviderUserID,
			&i.CreatedAt, &i.LastUsedAt); err != nil {
			return nil, err
		}
		out = append(out, &i)
	}
	return out, rows.Err()
}

// OAuthProfile is the provider-agnostic payload LinkLogin consumes. Fields
// that aren't applicable for a given provider are left zero (Google has no
// stable username, for instance).
type OAuthProfile struct {
	Provider       string // e.g. "github", "google"
	ProviderUserID string // stable per-provider user identifier
	// Username is a provider-supplied handle that may be used as a fallback
	// match when an invitee row exists with no identity yet (the original
	// "superuser invites by GitHub login" flow). Empty for providers that
	// don't expose a username (Google).
	Username  string
	Name      string
	AvatarURL string
	// Email is a provider-asserted verified email, or "". Used both as a
	// fallback to find an existing user (cross-provider match by verified
	// address) and to populate user_emails on first link.
	Email string
}

// upsertEmailTx upserts a verified email row for userID inside the given
// transaction. It reports whether the email is now owned by userID (claimed).
// A no-op (claimed=false) happens when the address is empty, or — crucially —
// when the address is already a verified email of a DIFFERENT user: the
// ON CONFLICT update is guarded to the same user_id, so a foreign address
// affects no rows rather than being silently re-pointed. The caller can then
// surface that instead of proceeding blind.
func upsertEmailTx(ctx context.Context, tx pgx.Tx, userID int64, address string) (claimed bool, err error) {
	addr := strings.TrimSpace(address)
	if addr == "" {
		return false, nil
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO user_emails (user_id, address, verified, verified_at)
		VALUES ($1, $2, TRUE, NOW())
		ON CONFLICT (lower(address)) DO UPDATE
		SET verified = TRUE, verified_at = NOW(), verify_token = NULL
		WHERE user_emails.user_id = EXCLUDED.user_id`,
		userID, addr)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ensurePrimaryEmailTx marks the given login address as the user's primary
// email, but only if they don't already have one. This makes the login email
// primary for brand-new accounts (and restores a primary if it were ever lost)
// without overriding an existing primary on every repeat sign-in — so a future
// "choose your primary address" preference wouldn't be silently reset here.
func ensurePrimaryEmailTx(ctx context.Context, tx pgx.Tx, userID int64, address string) error {
	addr := strings.TrimSpace(address)
	if addr == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `
		UPDATE user_emails SET is_primary = TRUE
		WHERE user_id = $1 AND lower(address) = lower($2) AND verified
		  AND NOT EXISTS (
		      SELECT 1 FROM user_emails WHERE user_id = $1 AND is_primary)`,
		userID, addr)
	return err
}

// linkIdentityTx writes (or refreshes last_used_at on) the identity row that
// ties a user to a (provider, provider_user_id) pair.
func linkIdentityTx(ctx context.Context, tx pgx.Tx, userID int64, provider, providerUserID string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO user_identities (user_id, provider, provider_user_id, last_used_at)
		VALUES ($1, $2, $3, NOW())
		ON CONFLICT (provider, provider_user_id) DO UPDATE
		SET last_used_at = NOW()`,
		userID, provider, providerUserID)
	return err
}

// LinkOutcome tells the caller which branch of LinkLogin matched. The auth
// handler inspects this to decide whether to send a side-channel
// notification — specifically, LinkOutcomeCrossProvider is the case where
// a new sign-in method gets attached to an existing account via a
// verified-email match (Step 2), which the account holder ought to know
// about so they can react if it wasn't them.
type LinkOutcome int

const (
	// LinkOutcomeExisting — the (provider, provider_user_id) was already
	// known. A normal repeat sign-in.
	LinkOutcomeExisting LinkOutcome = iota
	// LinkOutcomeBootstrap — no users existed; this profile created the
	// very first user (promoted to superuser).
	LinkOutcomeBootstrap
	// LinkOutcomeInviteeLinked — an invitee row matched by username and a
	// fresh identity row was attached to it.
	LinkOutcomeInviteeLinked
	// LinkOutcomeCrossProvider — an existing user was located via a
	// verified-email match and a new identity row was attached.
	LinkOutcomeCrossProvider
	// LinkOutcomeOpenSignup — no match anywhere, and this isn't the
	// first user either; a fresh regular account was created via open
	// signups.
	LinkOutcomeOpenSignup
)

// LinkLogin records a successful OAuth sign-in. Lookup order:
//  1. existing identity row matching (Provider, ProviderUserID) — known user,
//     fall through and refresh profile fields.
//  2. user with a verified email matching p.Email — cross-provider link
//     (e.g. existing GitHub user signs in with Google for the first time).
//     New identity row is added.
//  3. invitee row with no identity yet, matched by username — only when
//     p.Username is non-empty (i.e. GitHub providing a handle that matches
//     an invitation). New identity row is added.
//  4. no match: a brand-new user row is created. bootstrapAsSuperuser
//     promotes the very first user to superuser so the operator can manage
//     the deployment; subsequent users are regular accounts.
//
// Returns ErrNotFound only when the matched user is inactive — open
// signups create a brand-new account in the no-match branch instead of
// rejecting unknown identities.
//
// The returned LinkOutcome tells the caller which step matched so it can
// trigger side effects (e.g. notifying the account holder of a new linked
// identity).
func (s *Store) LinkLogin(ctx context.Context, p OAuthProfile, bootstrapAsSuperuser bool) (*User, LinkOutcome, error) {
	if p.Provider == "" || p.ProviderUserID == "" {
		return nil, 0, errors.New("provider and provider_user_id required")
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback(ctx)

	u, step, err := s.findUserForLogin(ctx, tx, p)
	if err != nil {
		return nil, 0, err
	}

	outcome := LinkOutcomeExisting
	switch step {
	case findStepEmailMatch:
		outcome = LinkOutcomeCrossProvider
	case findStepInviteeMatch:
		outcome = LinkOutcomeInviteeLinked
	}

	if u == nil {
		// No match anywhere — open signup. The first ever user is
		// promoted to superuser via bootstrapAsSuperuser; everyone after
		// them signs up as a regular account. insertNewUserTx wraps the
		// INSERT in a SAVEPOINT-based retry loop so two concurrent
		// first-signups racing past the username pre-check don't 500 on
		// the lower(username) unique index.
		u, err = insertNewUserTx(ctx, tx, p, bootstrapAsSuperuser)
		if err != nil {
			return nil, 0, err
		}
		if bootstrapAsSuperuser {
			outcome = LinkOutcomeBootstrap
		} else {
			outcome = LinkOutcomeOpenSignup
		}
	} else {
		if !u.IsActive {
			return nil, 0, ErrNotFound
		}
		err = tx.QueryRow(ctx, `
			UPDATE users SET
				name = CASE WHEN $2 = '' THEN name ELSE $2 END,
				avatar_url = CASE WHEN $3 = '' THEN avatar_url ELSE $3 END,
				last_login_at = NOW(),
				updated_at = NOW()
			WHERE id = $1
			RETURNING `+userColumns,
			u.ID, p.Name, p.AvatarURL,
		).Scan(&u.ID, &u.Username, &u.Name, &u.AvatarURL,
			&u.IsSuperuser, &u.IsActive, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.HomeAddress,
			&u.SessionVersion, &u.PaperSize, &u.HideExplore, &u.HideMaps, &u.HomeLat, &u.HomeLon, &u.HomeTZ, &u.RideServices, &u.HiddenMapServices)
		if err != nil {
			return nil, 0, err
		}
	}

	if outcome == LinkOutcomeExisting {
		// Step 1 path: identity row already exists; just bump last_used_at.
		if _, err := tx.Exec(ctx,
			`UPDATE user_identities SET last_used_at = NOW()
			 WHERE provider = $1 AND provider_user_id = $2`,
			p.Provider, p.ProviderUserID); err != nil {
			return nil, 0, err
		}
	} else {
		if err := linkIdentityTx(ctx, tx, u.ID, p.Provider, p.ProviderUserID); err != nil {
			return nil, 0, err
		}
	}
	claimed, err := upsertEmailTx(ctx, tx, u.ID, p.Email)
	if err != nil {
		return nil, 0, err
	}
	if claimed {
		// The login email is owned by this user; make it the primary
		// notification address if they don't already have one.
		if err := ensurePrimaryEmailTx(ctx, tx, u.ID, p.Email); err != nil {
			return nil, 0, err
		}
	}
	if !claimed && strings.TrimSpace(p.Email) != "" {
		// The provider-asserted verified email is already owned by another
		// account, so it wasn't linked here. Sign-in still proceeds (the
		// identity is linked), but surface the condition — silently dropping it
		// is how cross-account email confusion goes unnoticed. The address is a
		// PII value and a known duplicate, so it is intentionally not logged.
		slog.Warn("LinkLogin: provider email already owned by another account; not linked",
			"user_id", u.ID, "provider", p.Provider)
	}
	// Convert any pending friend invites addressed to this user's verified
	// emails into accepted friendships. Runs after upsertEmailTx so the
	// email row exists.
	if _, err := consumePendingInvitesTx(ctx, tx, u.ID); err != nil {
		return nil, 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, 0, err
	}
	return u, outcome, nil
}

// findStep encodes which branch in findUserForLogin matched.
type findStep int

const (
	findStepNone findStep = iota
	findStepIdentityMatch
	findStepEmailMatch
	findStepInviteeMatch
)

// insertNewUserTx creates a brand-new users row, picking a unique username
// from p. Candidates are tried in order: provider login, email local-part,
// then "user", followed by base + numeric suffix (base2, base3, …).
//
// Each candidate is attempted inside a SAVEPOINT so that two concurrent
// first-signups racing past a pre-allocation EXISTS check (one wins the
// insert, the other hits the lower(username) unique constraint) don't
// poison the outer transaction — the loser rolls back to the savepoint
// and retries with the next suffix instead of bubbling up a 500.
func insertNewUserTx(ctx context.Context, tx pgx.Tx, p OAuthProfile, bootstrapAsSuperuser bool) (*User, error) {
	base := strings.TrimSpace(p.Username)
	if base == "" {
		if at := strings.IndexByte(p.Email, '@'); at > 0 {
			base = p.Email[:at]
		}
	}
	if base == "" {
		base = "user"
	}
	for attempt := 0; attempt < 1000; attempt++ {
		candidate := base
		if attempt > 0 {
			candidate = fmt.Sprintf("%s%d", base, attempt+1)
		}
		if _, err := tx.Exec(ctx, `SAVEPOINT user_insert`); err != nil {
			return nil, err
		}
		u := &User{}
		err := tx.QueryRow(ctx, `
			INSERT INTO users (username, name, avatar_url,
				is_superuser, is_active, last_login_at)
			VALUES ($1, $2, $3, $4, TRUE, NOW())
			RETURNING `+userColumns,
			candidate, p.Name, p.AvatarURL, bootstrapAsSuperuser,
		).Scan(&u.ID, &u.Username, &u.Name, &u.AvatarURL,
			&u.IsSuperuser, &u.IsActive, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.HomeAddress,
			&u.SessionVersion, &u.PaperSize, &u.HideExplore, &u.HideMaps, &u.HomeLat, &u.HomeLon, &u.HomeTZ, &u.RideServices, &u.HiddenMapServices)
		if err == nil {
			if _, e := tx.Exec(ctx, `RELEASE SAVEPOINT user_insert`); e != nil {
				return nil, e
			}
			return u, nil
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			if _, e := tx.Exec(ctx, `ROLLBACK TO SAVEPOINT user_insert`); e != nil {
				return nil, e
			}
			continue
		}
		return nil, err
	}
	return nil, errors.New("could not allocate unique username")
}

// findUserForLogin runs the three lookup steps documented on LinkLogin and
// returns (user, step, err). step is findStepNone only when user is nil.
func (s *Store) findUserForLogin(ctx context.Context, tx pgx.Tx, p OAuthProfile) (*User, findStep, error) {
	// Step 1: existing identity row.
	u := &User{}
	err := tx.QueryRow(ctx, `
		SELECT `+prefixed(userColumns, "u.")+`
		FROM users u
		JOIN user_identities i ON i.user_id = u.id
		WHERE i.provider = $1 AND i.provider_user_id = $2`,
		p.Provider, p.ProviderUserID,
	).Scan(&u.ID, &u.Username, &u.Name, &u.AvatarURL,
		&u.IsSuperuser, &u.IsActive, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.HomeAddress,
		&u.SessionVersion, &u.PaperSize, &u.HideExplore, &u.HideMaps, &u.HomeLat, &u.HomeLon, &u.HomeTZ, &u.RideServices, &u.HiddenMapServices)
	if err == nil {
		return u, findStepIdentityMatch, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, findStepNone, err
	}

	// Step 2: cross-provider match by verified email.
	if p.Email != "" {
		u = &User{}
		err = tx.QueryRow(ctx, `
			SELECT `+prefixed(userColumns, "u.")+`
			FROM users u
			JOIN user_emails e ON e.user_id = u.id
			WHERE lower(e.address) = lower($1) AND e.verified = TRUE
			LIMIT 1`,
			p.Email,
		).Scan(&u.ID, &u.Username, &u.Name, &u.AvatarURL,
			&u.IsSuperuser, &u.IsActive, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.HomeAddress,
			&u.SessionVersion, &u.PaperSize, &u.HideExplore, &u.HideMaps, &u.HomeLat, &u.HomeLon, &u.HomeTZ, &u.RideServices, &u.HiddenMapServices)
		if err == nil {
			return u, findStepEmailMatch, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, findStepNone, err
		}
	}

	// Step 3: invitee row matched by username (when the provider gives one
	// and the row has no identities linked yet). Falling back here lets a
	// superuser pre-create a row by username before the user first signs
	// in via GitHub.
	if p.Username != "" {
		u = &User{}
		err = tx.QueryRow(ctx, `
			SELECT `+userColumns+` FROM users
			WHERE lower(username) = lower($1)
			  AND NOT EXISTS (SELECT 1 FROM user_identities WHERE user_id = users.id)`,
			p.Username,
		).Scan(&u.ID, &u.Username, &u.Name, &u.AvatarURL,
			&u.IsSuperuser, &u.IsActive, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.HomeAddress,
			&u.SessionVersion, &u.PaperSize, &u.HideExplore, &u.HideMaps, &u.HomeLat, &u.HomeLon, &u.HomeTZ, &u.RideServices, &u.HiddenMapServices)
		if err == nil {
			return u, findStepInviteeMatch, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, findStepNone, err
		}
	}

	return nil, findStepNone, nil
}

// prefixed prepends `prefix` to each comma-separated column in `cols` so
// the same column list can be reused inside JOIN queries.
func prefixed(cols, prefix string) string {
	parts := strings.Split(cols, ",")
	for i, p := range parts {
		parts[i] = prefix + strings.TrimSpace(p)
	}
	return strings.Join(parts, ", ")
}
