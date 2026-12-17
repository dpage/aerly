import { useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  ListItemIcon,
  Menu,
  MenuItem,
  Snackbar,
  Stack,
  Tab,
  Tabs,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PeopleIcon from '@mui/icons-material/PeopleOutline';
import EditIcon from '@mui/icons-material/EditOutlined';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
import FileDownloadIcon from '@mui/icons-material/FileDownloadOutlined';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdfOutlined';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import NotificationsActiveIcon from '@mui/icons-material/NotificationsActiveOutlined';
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNoneOutlined';

import { api } from '../api/client';
import { showExternalPlansEnabled } from '../lib/showExternalPlans';
import { useTripDescriptionCollapsed } from '../lib/tripDescriptionCollapsed';
import { useStore } from '../state/store';
import { useOnlineStatus } from '../pwa';
import { countPlansNeedingZone, fmtTripDates, plansOutsideTripDates } from '../lib/trip-format';
import AddToTripDialog from '../components/AddToTripDialog';
import TripMembersDialog from '../components/TripMembersDialog';
import TripEditDialog from '../components/TripEditDialog';
import CalendarSubscribeDialog from '../components/CalendarSubscribeDialog';
import TripRemindersDialog from '../components/TripRemindersDialog';
import Markdown from '../components/Markdown';

/** Trip detail layout (spec §11). Holds the Timeline / Map sub-tabs and loads
 * the trip into the store on mount; the active tab renders via the nested
 * route `<Outlet>`. Wave 0b wires loading + tab navigation; the tab bodies are
 * placeholders fleshed out in Wave 1F. */
export default function TripDetail() {
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const tripId = Number(params.id);

  // Where "Back" should return to: the list we arrived from (TripList stashes
  // its pathname in the navigation state), defaulting to the home trips list
  // when there's no origin (e.g. a deep link or a hard refresh). Captured once
  // on mount — switching the Timeline/Map tabs replaces location.state, so we
  // read it lazily here to keep the origin stable for the page's lifetime.
  const [backTo] = useState<string>(() => {
    const from = (location.state as { from?: string } | null)?.from;
    return typeof from === 'string' ? from : '/';
  });

  const currentTrip = useStore((s) => s.currentTrip);
  const currentTripStatus = useStore((s) => s.currentTripStatus);
  const hideMaps = useStore((s) => s.me?.hide_maps ?? false);
  // Explore hides when the user opts out or the server has no POI resolver.
  const exploreEnabled = useStore((s) => s.capabilities?.explore_enabled ?? true);
  const hideExplore = useStore((s) => s.me?.hide_explore ?? false) || !exploreEnabled;
  const loadTrip = useStore((s) => s.loadTrip);
  const clearCurrentTrip = useStore((s) => s.clearCurrentTrip);
  const online = useOnlineStatus();
  const [shareOpen, setShareOpen] = useState(false);
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [newPlanOpen, setNewPlanOpen] = useState(false);
  // Below md the seven toolbar buttons crowd the trip name off-screen — on phones
  // and on tablets, where they still don't fit beside the meta line — so the
  // secondary actions collapse into an overflow (⋮) menu; New plan stays primary.
  const [actionsAnchor, setActionsAnchor] = useState<HTMLElement | null>(null);
  // Surfaces a failure if an export download (.ics / PDF) can't be fetched.
  const [exportError, setExportError] = useState<string | null>(null);
  const [descCollapsed, setDescCollapsed] = useTripDescriptionCollapsed();
  const theme = useTheme();
  const isNarrow = useMediaQuery(theme.breakpoints.down('md'));
  // Page gutter for every block stacked above the tab body. The narrow layout
  // buys back horizontal room for the title, and each block has to quote the
  // same value or the page grows a ragged left edge — the dates warning and the
  // description toggle sitting a gutter to the right of the tags above them.
  const pagePx = isNarrow ? 1.5 : 3;
  const closeActions = () => setActionsAnchor(null);

  const exportIcs = () => {
    void api.exportTripIcs(tripId).catch((err: unknown) => {
      setExportError(err instanceof Error ? err.message : String(err));
    });
  };

  const exportPdf = () => {
    // Match the on-screen view: include external feed events in the PDF only
    // when the viewer's "Show external plans" toggle is on.
    void api.exportTripPdf(tripId, showExternalPlansEnabled()).catch((err: unknown) => {
      setExportError(err instanceof Error ? err.message : String(err));
    });
  };

  const dismissExportError = () => setExportError(null);

  useEffect(() => {
    if (!Number.isFinite(tripId)) return;
    void loadTrip(tripId);
    return () => clearCurrentTrip();
  }, [tripId, loadTrip, clearCurrentTrip]);

  const goToListWithTag = (tag: string) => {
    navigate(`${backTo}?filter=${encodeURIComponent(tag)}`);
  };

  const onMap = location.pathname.endsWith('/map');
  const onExplore = location.pathname.endsWith('/explore');
  let tab = onMap ? 'map' : onExplore ? 'explore' : 'timeline';
  // If the active tab has since been hidden (e.g. a stale URL before the route
  // redirect lands), fall back to Timeline so MUI Tabs has a matching value.
  if ((tab === 'map' && hideMaps) || (tab === 'explore' && hideExplore)) tab = 'timeline';
  const loaded = currentTrip?.id === tripId ? currentTrip : null;
  // No internal id in the placeholder: until the trip loads we show no name
  // rather than "Trip #35". The body below shows a spinner or a clean message.
  const title = loaded ? loaded.name : '';
  const unavailable = !loaded && currentTripStatus === 'error';
  // Secondary header line beside the name: destination and, when the trip has
  // any dates, its from/to span. Omitted entirely when neither is known.
  const hasDates =
    loaded != null &&
    Boolean(loaded.starts_on || loaded.ends_on || loaded.effective_start || loaded.effective_end);
  const meta = loaded
    ? [loaded.destination, hasDates ? fmtTripDates(loaded) : ''].filter(Boolean).join(' · ')
    : '';
  // Only owners/editors get the tag editor; viewers see nothing to change.
  const canEdit = loaded != null && loaded.my_role !== 'viewer';
  // The Reminders action's icon shows whether this member has opted in, since
  // the switch itself now lives in a dialog rather than on the page (#181).
  // The icon is decorative, so the accessible name carries the state too.
  const RemindersIcon = loaded?.reminder_opted_in ? NotificationsActiveIcon : NotificationsNoneIcon;
  const remindersLabel = loaded?.reminder_opted_in ? 'Reminders: on' : 'Reminders: off';
  const datesMismatch = loaded != null && plansOutsideTripDates(loaded, loaded.plans);
  const zoneCount = loaded != null ? countPlansNeedingZone(loaded.plans) : 0;

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {isNarrow ? (
        <Box sx={{ px: pagePx, pt: 2, display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
          <Tooltip title="Back to trips">
            <IconButton
              size="small"
              edge="start"
              aria-label="Back to trips"
              onClick={() => navigate(backTo)}
              sx={{ flexShrink: 0 }}
            >
              <ArrowBackIcon />
            </IconButton>
          </Tooltip>
          {/* Content column: title + actions on top, dates on their own
              full-width line below so they're never squeezed off-screen. */}
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <Typography variant="h5" noWrap sx={{ flexGrow: 1, minWidth: 0 }}>
                {title}
              </Typography>
              {loaded && canEdit && online && (
                <Button
                  variant="contained"
                  size="small"
                  startIcon={<AddIcon />}
                  onClick={() => setNewPlanOpen(true)}
                  sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                >
                  New plan
                </Button>
              )}
              {loaded && online && (
                <>
                  <Tooltip title="More actions">
                    <IconButton
                      size="small"
                      aria-label="More actions"
                      onClick={(e) => setActionsAnchor(e.currentTarget)}
                      sx={{ flexShrink: 0 }}
                    >
                      <MoreVertIcon />
                    </IconButton>
                  </Tooltip>
                  <Menu
                    anchorEl={actionsAnchor}
                    open={actionsAnchor !== null}
                    onClose={closeActions}
                    anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                    transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                  >
                    {canEdit && (
                      <MenuItem
                        onClick={() => {
                          closeActions();
                          setEditOpen(true);
                        }}
                      >
                        <ListItemIcon>
                          <EditIcon fontSize="small" />
                        </ListItemIcon>
                        Edit
                      </MenuItem>
                    )}
                    <MenuItem
                      onClick={() => {
                        closeActions();
                        setShareOpen(true);
                      }}
                    >
                      <ListItemIcon>
                        <PeopleIcon fontSize="small" />
                      </ListItemIcon>
                      Share
                    </MenuItem>
                    <MenuItem
                      aria-label={remindersLabel}
                      onClick={() => {
                        closeActions();
                        setRemindersOpen(true);
                      }}
                    >
                      <ListItemIcon>
                        <RemindersIcon fontSize="small" />
                      </ListItemIcon>
                      Reminders
                    </MenuItem>
                    <MenuItem
                      onClick={() => {
                        closeActions();
                        setSubscribeOpen(true);
                      }}
                    >
                      <ListItemIcon>
                        <CalendarMonthIcon fontSize="small" />
                      </ListItemIcon>
                      Subscribe
                    </MenuItem>
                    <MenuItem
                      onClick={() => {
                        closeActions();
                        exportIcs();
                      }}
                    >
                      <ListItemIcon>
                        <FileDownloadIcon fontSize="small" />
                      </ListItemIcon>
                      Export .ics
                    </MenuItem>
                    <MenuItem
                      onClick={() => {
                        closeActions();
                        exportPdf();
                      }}
                    >
                      <ListItemIcon>
                        <PictureAsPdfIcon fontSize="small" />
                      </ListItemIcon>
                      Download PDF
                    </MenuItem>
                  </Menu>
                </>
              )}
            </Box>
            {meta && (
              <Typography variant="body2" color="text.secondary" noWrap sx={{ maxWidth: '100%' }}>
                {meta}
              </Typography>
            )}
          </Box>
        </Box>
      ) : (
        <Box sx={{ px: pagePx, pt: 2, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {/* Row 1: back button + title */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <Button size="small" onClick={() => navigate(backTo)}>
              ← Trips
            </Button>
            <Typography variant="h5" noWrap>
              {title}
            </Typography>
          </Box>
          {/* Row 2: meta + buttons. The actions hug the right edge whether or not
              the trip has a meta line — with meta present its flexGrow eats the
              slack, and justifyContent covers the case where it's absent (a trip
              with no destination and no dates) for viewers, who have no
              New plan button to carry the alignment. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, justifyContent: 'flex-end' }}>
            {meta && (
              <Typography
                variant="body2"
                color="text.secondary"
                noWrap
                sx={{ flexGrow: 1, minWidth: 0 }}
              >
                {meta}
              </Typography>
            )}
            {loaded && canEdit && online && (
              <Button
                variant="contained"
                size="small"
                startIcon={<AddIcon />}
                onClick={() => setNewPlanOpen(true)}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                New plan
              </Button>
            )}
            {loaded && canEdit && online && (
              <Button
                size="small"
                startIcon={<EditIcon />}
                onClick={() => setEditOpen(true)}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                Edit
              </Button>
            )}
            {loaded && online && (
              <Button
                size="small"
                startIcon={<PeopleIcon />}
                onClick={() => setShareOpen(true)}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                Share
              </Button>
            )}
            {loaded && online && (
              <Button
                size="small"
                startIcon={<RemindersIcon />}
                aria-label={remindersLabel}
                onClick={() => setRemindersOpen(true)}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                Reminders
              </Button>
            )}
            {loaded && online && (
              <Button
                size="small"
                startIcon={<CalendarMonthIcon />}
                onClick={() => setSubscribeOpen(true)}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                Subscribe
              </Button>
            )}
            {loaded && online && (
              <Button
                size="small"
                startIcon={<FileDownloadIcon />}
                onClick={exportIcs}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                Export .ics
              </Button>
            )}
            {loaded && online && (
              <Button
                size="small"
                startIcon={<PictureAsPdfIcon />}
                onClick={exportPdf}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                Download PDF
              </Button>
            )}
          </Box>
        </Box>
      )}
      {datesMismatch && (
        <Box sx={{ px: pagePx, pt: 1 }}>
          <Alert severity="warning" sx={{ py: 0 }}>
            Some plans fall outside this trip&apos;s dates
            {canEdit ? ' — check the dates with Edit.' : '.'}
          </Alert>
        </Box>
      )}
      {zoneCount > 0 && (
        <Box sx={{ px: pagePx, pt: 1 }}>
          <Alert severity="info" sx={{ py: 0 }}>
            {zoneCount === 1 ? '1 plan needs a time zone' : `${zoneCount} plans need a time zone`}
          </Alert>
        </Box>
      )}
      {loaded && loaded.tags && loaded.tags.length > 0 && (
        <Box sx={{ px: pagePx, pt: 1 }}>
          <Stack direction="row" flexWrap="wrap" gap={0.5}>
            {loaded.tags.map((tag) => (
              <Chip
                key={tag}
                label={tag}
                size="small"
                variant="outlined"
                onClick={() => goToListWithTag(tag)}
                sx={{ height: 22, '& .MuiChip-label': { px: 1, fontSize: 12 }, cursor: 'pointer' }}
              />
            ))}
          </Stack>
        </Box>
      )}
      {loaded && loaded.description && loaded.description.trim() !== '' && (
        <Box sx={{ px: pagePx, pt: 1 }}>
          <Button
            size="small"
            onClick={() => setDescCollapsed(!descCollapsed)}
            startIcon={descCollapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
            aria-expanded={!descCollapsed}
            sx={{ color: 'text.secondary', textTransform: 'none', px: 0.5, minWidth: 0 }}
          >
            Description
          </Button>
          <Collapse in={!descCollapsed}>
            <Box sx={{ color: 'text.secondary', pl: 0.5 }}>
              <Markdown text={loaded.description} />
            </Box>
          </Collapse>
        </Box>
      )}
      {/* Tabs + routed body once the trip is loaded; otherwise a spinner while
          it loads, or a clean message when it can't be (offline and not cached,
          or no longer available) — never an internal id or a stuck "Loading…". */}
      {loaded ? (
        <>
          <Tabs
            value={tab}
            onChange={(_e, v) =>
              navigate(
                v === 'map'
                  ? `/trips/${tripId}/map`
                  : v === 'explore'
                    ? `/trips/${tripId}/explore`
                    : `/trips/${tripId}`,
              )
            }
            sx={{ px: pagePx, borderBottom: 1, borderColor: 'divider' }}
          >
            <Tab label="Timeline" value="timeline" />
            {!hideMaps && <Tab label="Map" value="map" />}
            {!hideExplore && <Tab label="Explore" value="explore" />}
          </Tabs>
          <Box sx={{ position: 'relative', flexGrow: 1, minHeight: 0, overflowY: 'auto' }}>
            <Outlet />
          </Box>
        </>
      ) : unavailable ? (
        <Box sx={{ px: pagePx, pt: 3 }}>
          <Alert severity="info">
            {online
              ? "Sorry, this trip couldn't be loaded. Please try again."
              : "This trip isn't saved for offline viewing yet. Reconnect to the internet to open it."}
          </Alert>
        </Box>
      ) : (
        <Box sx={{ display: 'grid', placeItems: 'center', flexGrow: 1, minHeight: 0 }}>
          <CircularProgress />
        </Box>
      )}
      {loaded && canEdit && (
        <AddToTripDialog
          open={newPlanOpen}
          tripId={loaded.id}
          onClose={() => setNewPlanOpen(false)}
        />
      )}
      {loaded && canEdit && (
        <TripEditDialog
          open={editOpen}
          trip={loaded}
          onClose={() => setEditOpen(false)}
          onDeleted={() => navigate(backTo)}
          // Open the trip the plans went to, keeping Back pointed at the list.
          onMerged={(toTripId) => navigate(`/trips/${toTripId}`, { state: { from: backTo } })}
        />
      )}
      {loaded && (
        <TripMembersDialog
          open={shareOpen}
          tripId={loaded.id}
          myRole={loaded.my_role}
          members={loaded.members}
          passengerIds={loaded.passenger_ids}
          shareAllFriendsRole={loaded.share_all_friends_role}
          onClose={() => setShareOpen(false)}
        />
      )}
      {loaded && (
        <TripRemindersDialog
          open={remindersOpen}
          trip={loaded}
          onClose={() => setRemindersOpen(false)}
        />
      )}
      <CalendarSubscribeDialog
        open={subscribeOpen}
        onClose={() => setSubscribeOpen(false)}
        scope="trip"
        id={tripId}
        title={title}
      />
      <Snackbar
        open={exportError !== null}
        autoHideDuration={6000}
        onClose={dismissExportError}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="error" onClose={dismissExportError} sx={{ width: '100%' }}>
          Couldn&apos;t download this trip: {exportError}
        </Alert>
      </Snackbar>
    </Box>
  );
}
