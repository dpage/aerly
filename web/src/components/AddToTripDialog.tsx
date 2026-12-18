import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../state/helpers';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  InputLabel,
  LinearProgress,
  Link,
  MenuItem,
  Select,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { DateTimePicker } from '@mui/x-date-pickers/DateTimePicker';
import { parseISO } from 'date-fns';

import { useStore } from '../state/store';
import {
  ACCOMMODATION_KINDS,
  bandEdgeLabels,
  fmtPartPlaces,
  isTransferType,
  neighbourZone,
  PARKING_SERVICES,
  PLAN_TYPES,
  planTypeLabel,
  typeHasEnd,
} from '../lib/trip-format';
import { blockFor, fmtDate, fmtFull, localDigits } from '../lib/time';
import PlanTypeIcon from './PlanTypeIcon';
import TimezoneSelect from './TimezoneSelect';
import type {
  ConfirmPlanInput,
  CreatePlanInput,
  FlightDetail,
  HotelDetail,
  Plan,
  PlanPartInput,
  PlanType,
  ProposedPlan,
  TZSource,
} from '../api/types';

interface AddToTripDialogProps {
  open: boolean;
  /** The trip the new plan(s) land in — always known, as this is only opened
   * from the trip page (the "New plan" action). */
  tripId: number;
  onClose: () => void;
  /** Seeds the manual form — e.g. from a map POI the user tapped "Add to
   * trip" on — with a type, title and, when known, a pinned location. */
  prefill?: PlanPrefill;
}

/** Seed data for the manual tab, used to open the dialog pre-filled — for
 * example from a POI on the map, which supplies its own coordinates that
 * should be pinned rather than re-geocoded from the address. */
export interface PlanPrefill {
  type: PlanType;
  title: string;
  startLabel?: string;
  startAddress?: string;
  startLat?: number;
  startLon?: number;
}

type CaptureTab = 'manual' | 'paste' | 'upload' | 'email';

/** Confidence below this gets flagged in the confirm step (spec §6 — "anything
 * it's unsure about is flagged rather than silently guessed"). */
const LOW_CONFIDENCE = 0.6;

/** Capture dialog (spec §6 / §6.3): tabs Manual / Paste / Upload / From email.
 * Manual builds a CreatePlanInput and calls `createPlan`; paste/upload call
 * `ingest` and render the returned proposals in an editable confirm step
 * (low-confidence flags + proposed supersessions) before `confirmIngest`;
 * "From email" surfaces the forwarding address the backend exposes. */
export default function AddToTripDialog({
  open,
  tripId,
  onClose,
  prefill,
}: AddToTripDialogProps) {
  const capabilities = useStore((s) => s.capabilities);
  const createPlan = useStore((s) => s.createPlan);
  const ingest = useStore((s) => s.ingest);
  const confirmIngest = useStore((s) => s.confirmIngest);
  const clearIngest = useStore((s) => s.clearIngest);
  const ingestProposals = useStore((s) => s.ingestProposals);
  const ingestBusy = useStore((s) => s.ingestBusy);
  const setError = useStore((s) => s.setError);
  // The trip's fixed start, when set: a new plan defaults to it.
  const tripStartsOn = useStore((s) =>
    s.currentTrip?.id === tripId ? s.currentTrip.starts_on : undefined,
  );

  // The trip's plans, for pre-filling a new plan's zone from its neighbours.
  const tripPlans = useStore((s) => (s.currentTrip?.id === tripId ? s.currentTrip.plans : undefined));

  const [tab, setTab] = useState<CaptureTab>('manual');
  const [busy, setBusy] = useState(false);
  // Flips once an ingest call has succeeded, handing the dialog over to the
  // confirm step. Driven separately from `ingestProposals` so an empty result
  // ("nothing found") still shows the confirm step's retry affordance.
  const [submitted, setSubmitted] = useState(false);

  // Reset transient state every time the dialog opens. The Manual tab is
  // always the default — which also covers a `prefill` (e.g. from a map POI),
  // since that only ever seeds the manual form.
  useEffect(() => {
    if (!open) return;
    setTab('manual');
    setBusy(false);
    setSubmitted(false);
    clearIngest();
  }, [open, clearIngest]);

  const handleClose = () => {
    clearIngest();
    onClose();
  };

  const handleIngest = async (input: {
    text?: string;
    file?: File;
    source: 'paste' | 'upload';
  }) => {
    setBusy(true);
    try {
      await ingest(tripId, { text: input.text, file: input.file, source: input.source });
      // Success: the store now holds the proposals; hand over to the confirm
      // step (which reads them from the store).
      setSubmitted(true);
    } catch {
      // `ingest` already pushed the message to the global snackbar; stay on
      // the input step so the user can retry or edit.
    } finally {
      setBusy(false);
    }
  };

  const handleManualCreate = async (input: CreatePlanInput) => {
    setBusy(true);
    try {
      await createPlan(tripId, input);
      handleClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async (plans: ConfirmPlanInput[]) => {
    setBusy(true);
    try {
      await confirmIngest(tripId, plans);
      handleClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // The confirm step takes over the whole dialog once an ingest has returned.
  const inConfirm = submitted;
  const working = busy || ingestBusy;

  return (
    <Dialog open={open} onClose={handleClose} fullWidth maxWidth="sm">
      <DialogTitle>{inConfirm ? 'Confirm extracted plans' : 'New plan'}</DialogTitle>
      {working && <LinearProgress />}
      <DialogContent dividers>
        {inConfirm ? (
          <ConfirmStep
            proposals={ingestProposals}
            onCancel={() => {
              setSubmitted(false);
              clearIngest();
            }}
            onConfirm={handleConfirm}
            busy={working}
          />
        ) : (
          <>
            <Tabs
              value={tab}
              onChange={(_, v: CaptureTab) => setTab(v)}
              variant="fullWidth"
              sx={{ mb: 2 }}
            >
              <Tab value="manual" label="Manual" />
              <Tab value="paste" label="Paste text" />
              <Tab value="upload" label="Upload" />
              <Tab value="email" label="From email" />
            </Tabs>

            {tab === 'manual' && (
              <ManualTab
                disabled={working}
                onCreate={handleManualCreate}
                prefill={prefill}
                tripStartsOn={tripStartsOn}
                tripPlans={tripPlans}
              />
            )}
            {tab === 'paste' && (
              <PasteTab
                disabled={working}
                onIngest={(text) => void handleIngest({ text, source: 'paste' })}
              />
            )}
            {tab === 'upload' && (
              <UploadTab
                disabled={working}
                onIngest={(payload) => void handleIngest({ ...payload, source: 'upload' })}
              />
            )}
            {tab === 'email' && (
              <EmailTab
                enabled={capabilities.email_ingest_enabled}
                address={capabilities.email_ingest_address}
              />
            )}
          </>
        )}
      </DialogContent>
      {!inConfirm && (
        <DialogActions>
          <Button onClick={handleClose}>Cancel</Button>
        </DialogActions>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Manual tab — per-type form building a one-part CreatePlanInput.
// ---------------------------------------------------------------------------

interface ManualTabProps {
  disabled: boolean;
  onCreate: (input: CreatePlanInput) => void;
  /** Seeds the form on mount/refresh — see `PlanPrefill`. */
  prefill?: PlanPrefill;
  /** The trip's YYYY-MM-DD start, when set — the default start for a new plan. */
  tripStartsOn?: string;
  /** The trip's plans, for pre-filling a new plan's zone. */
  tripPlans?: Plan[];
}

/** The zone and source to send for one end of a new plan: a picked zone is
 * confirmed, a pre-filled one inferred, and none at all floating. */
function zoneAndSource(picked: string | null, guess: string): { tz: string; src: TZSource } {
  if (picked !== null) return { tz: picked, src: picked ? 'confirmed' : 'floating' };
  return guess ? { tz: guess, src: 'inferred' } : { tz: '', src: 'floating' };
}

function ManualTab({ disabled, onCreate, prefill, tripStartsOn, tripPlans }: ManualTabProps) {
  const tripStart = useMemo(() => (tripStartsOn ? parseISO(tripStartsOn) : null), [tripStartsOn]);
  const [type, setType] = useState<PlanType>(prefill?.type ?? 'flight');
  const [title, setTitle] = useState(prefill?.title ?? '');
  const [confRef, setConfRef] = useState('');
  const [ticketNumber, setTicketNumber] = useState('');
  const [cost, setCost] = useState('');
  const [currency, setCurrency] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [website, setWebsite] = useState('');
  const [notes, setNotes] = useState('');
  // These five are seeded twice, deliberately: the useState initializers above
  // handle the common case (a fresh ManualTab mount), and the effect below
  // re-seeds when a new prefill CONTENT arrives into an already-mounted tab.
  const [startLabel, setStartLabel] = useState(prefill?.startLabel ?? '');
  const [endLabel, setEndLabel] = useState('');
  const [startAddress, setStartAddress] = useState(prefill?.startAddress ?? '');
  const [endAddress, setEndAddress] = useState('');
  const [startLat, setStartLat] = useState<number | undefined>(prefill?.startLat);
  const [startLon, setStartLon] = useState<number | undefined>(prefill?.startLon);
  const [startsAt, setStartsAt] = useState<Date | null>(() => defaultStart(tripStart));
  const [endsAt, setEndsAt] = useState<Date | null>(null);
  // A zone the user typed or picked; null while they have not touched it, when
  // the neighbouring part's zone is shown instead and sent as a guess.
  const [startTzPicked, setStartTzPicked] = useState<string | null>(null);
  const [endTzPicked, setEndTzPicked] = useState<string | null>(null);
  const startTzGuess = useMemo(
    () => neighbourZone(tripPlans ?? [], startsAt?.getTime() ?? Number.NaN),
    [tripPlans, startsAt],
  );
  // A single-place type (a stay, a hire) usually ends where it started, so its
  // end takes the start's zone, picked or guessed; a transfer's end is
  // somewhere else, so it looks at the trip around the end time instead.
  const endSharesStartZone = !isTransferType(type);
  const endTzGuess = useMemo(
    () =>
      endSharesStartZone
        ? (startTzPicked ?? startTzGuess)
        : neighbourZone(tripPlans ?? [], endsAt?.getTime() ?? Number.NaN),
    [endSharesStartZone, startTzPicked, startTzGuess, tripPlans, endsAt],
  );

  // Re-seed if a fresh prefill arrives while the tab is already mounted (the
  // dialog stays mounted between opens; a POI tapped a second time supplies a
  // new prefill object rather than remounting the form). Keyed on the prefill's
  // CONTENT, not its object identity — a caller that passes an inline object
  // literal hands us a new-but-equal reference on every unrelated re-render, and
  // depending on `[prefill]` would then wipe whatever the user has since typed.
  useEffect(() => {
    if (!prefill) return;
    setType(prefill.type);
    setTitle(prefill.title);
    setStartLabel(prefill.startLabel ?? '');
    setStartAddress(prefill.startAddress ?? '');
    setStartLat(prefill.startLat);
    setStartLon(prefill.startLon);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed only when the prefill CONTENT changes, not on every new object identity
  }, [
    prefill?.type,
    prefill?.title,
    prefill?.startLabel,
    prefill?.startAddress,
    prefill?.startLat,
    prefill?.startLon,
  ]);

  // Flight uses the existing lookup affordance (ident + date) per PRD §6.3.
  const [ident, setIdent] = useState('');

  // Per-type detail fields (counts kept as strings, parsed on submit). Only the
  // block matching the chosen type is rendered and sent.
  const [hotelKind, setHotelKind] = useState('');
  const [hotelPhone, setHotelPhone] = useState('');
  const [roomType, setRoomType] = useState('');
  const [guests, setGuests] = useState('');
  const [trainOperator, setTrainOperator] = useState('');
  const [serviceNo, setServiceNo] = useState('');
  const [coach, setCoach] = useState('');
  const [seat, setSeat] = useState('');
  const [trainClass, setTrainClass] = useState('');
  const [platform, setPlatform] = useState('');
  const [groundProvider, setGroundProvider] = useState('');
  const [groundPhone, setGroundPhone] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [driver, setDriver] = useState('');
  const [pax, setPax] = useState('');
  const [reservationName, setReservationName] = useState('');
  const [partySize, setPartySize] = useState('');
  const [diningPhone, setDiningPhone] = useState('');
  const [excursionProvider, setExcursionProvider] = useState('');
  const [ticketCount, setTicketCount] = useState('');
  const [hireCategory, setHireCategory] = useState('');
  const [hireVehicle, setHireVehicle] = useState('');
  const [hireTransmission, setHireTransmission] = useState('');
  const [hireFuelPolicy, setHireFuelPolicy] = useState('');
  const [hireMileage, setHireMileage] = useState('');
  // Each carries its own currency, which need not match the plan's booking
  // currency; left blank the field is omitted rather than sent as zero — see
  // VehicleHireDetail's doc comment (unstated and a genuine zero excess are
  // different facts).
  const [excessAmount, setExcessAmount] = useState('');
  const [excessCurrency, setExcessCurrency] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositCurrency, setDepositCurrency] = useState('');
  const [parkingOperator, setParkingOperator] = useState('');
  const [parkingTerminal, setParkingTerminal] = useState('');
  const [parkingBay, setParkingBay] = useState('');
  const [parkingEntryCode, setParkingEntryCode] = useState('');
  const [parkingService, setParkingService] = useState('');
  const [parkingRegistration, setParkingRegistration] = useState('');

  const canSubmit = title.trim() !== '' && startsAt !== null && !disabled;

  const isFlight = type === 'flight';

  const submit = () => {
    if (!canSubmit || startsAt == null) return;
    // A flight's zones come from its airports once the ident resolves, so its
    // times go as wall-clock digits with no zone.
    const floating = { tz: '', src: 'floating' as TZSource };
    const start = isFlight ? floating : zoneAndSource(startTzPicked, startTzGuess);
    const end = isFlight ? floating : zoneAndSource(endTzPicked, endTzGuess);
    const part: PlanPartInput = {
      type,
      // The picker gives browser-local digits, which the server reads as wall
      // clock time in the zone sent alongside.
      start_local: localDigits(startsAt),
      start_tz: start.tz,
      start_tz_source: start.src,
      end_local: endsAt ? localDigits(endsAt) : undefined,
      end_tz: endsAt ? end.tz : undefined,
      end_tz_source: endsAt ? end.src : undefined,
      start_label: startLabel.trim() || undefined,
      end_label: endLabel.trim() || undefined,
      start_address: startAddress.trim() || undefined,
      end_address: endAddress.trim() || undefined,
    };
    // Coordinates from a prefill (e.g. a tapped map POI) are already known and
    // exact, so pin them rather than leaving the geocoder to guess from the
    // address text.
    if (startLat != null && startLon != null) {
      part.start_lat = startLat;
      part.start_lon = startLon;
      part.start_coords_pinned = true;
    }
    if (type === 'flight' && ident.trim()) {
      part.flight = { ident: ident.trim().toUpperCase() };
    }
    // Per-type detail. The stay's name is the single "Place" field
    // (start_label); mirror it into property_name so the map detail's "Name"
    // row stays in sync.
    if (type === 'hotel') {
      part.hotel = {
        property_name: startLabel.trim() || undefined,
        kind: hotelKind.trim() || undefined,
        room_type: roomType.trim() || undefined,
        guests: parseCount(guests),
        phone: hotelPhone.trim() || undefined,
      };
    } else if (type === 'train') {
      part.train = {
        operator: trainOperator.trim() || undefined,
        service_no: serviceNo.trim() || undefined,
        coach: coach.trim() || undefined,
        seat: seat.trim() || undefined,
        class: trainClass.trim() || undefined,
        platform: platform.trim() || undefined,
      };
    } else if (type === 'ground') {
      part.ground = {
        provider: groundProvider.trim() || undefined,
        phone: groundPhone.trim() || undefined,
        vehicle: vehicle.trim() || undefined,
        driver: driver.trim() || undefined,
        pax: parseCount(pax),
      };
    } else if (type === 'dining') {
      part.dining = {
        reservation_name: reservationName.trim() || undefined,
        party_size: parseCount(partySize),
        phone: diningPhone.trim() || undefined,
      };
    } else if (type === 'excursion') {
      part.excursion = {
        provider: excursionProvider.trim() || undefined,
        ticket_count: parseCount(ticketCount),
      };
    } else if (type === 'vehicle_hire') {
      part.vehicle_hire = {
        category: hireCategory.trim() || undefined,
        vehicle: hireVehicle.trim() || undefined,
        transmission: hireTransmission.trim() || undefined,
        fuel_policy: hireFuelPolicy.trim() || undefined,
        mileage: hireMileage.trim() || undefined,
        excess_amount: parseAmount(excessAmount),
        excess_currency: excessCurrency.trim() ? excessCurrency.trim().toUpperCase() : undefined,
        deposit_amount: parseAmount(depositAmount),
        deposit_currency: depositCurrency.trim()
          ? depositCurrency.trim().toUpperCase()
          : undefined,
      };
    } else if (type === 'parking') {
      // As with a hotel, the car park's name is the single "Car park" field
      // (start_label), mirrored into the detail.
      part.parking = {
        car_park: startLabel.trim() || undefined,
        operator: parkingOperator.trim() || undefined,
        terminal: parkingTerminal.trim() || undefined,
        bay: parkingBay.trim() || undefined,
        entry_code: parkingEntryCode.trim() || undefined,
        service: parkingService || undefined,
        registration: parkingRegistration.trim().toUpperCase() || undefined,
      };
    }
    const costNum = cost.trim() === '' ? undefined : Number(cost);
    const input: CreatePlanInput = {
      type,
      title: title.trim(),
      confirmation_ref: confRef.trim() || undefined,
      ticket_number: ticketNumber.trim() || undefined,
      notes: notes.trim() || undefined,
      cost_amount: costNum != null && !Number.isNaN(costNum) ? costNum : undefined,
      cost_currency: currency.trim().toUpperCase() || undefined,
      supplier_name: supplierName.trim() || undefined,
      contact_email: contactEmail.trim() || undefined,
      contact_phone: contactPhone.trim() || undefined,
      website: website.trim() || undefined,
      parts: [part],
    };
    onCreate(input);
  };

  // An ice cream stop isn't a booking: no ticket or supplier, and its
  // "confirmation" is just the name a table was held under.
  const isIceCream = type === 'ice_cream';
  // Point-to-point types carry a distinct departure and arrival address.
  const isTransfer = type === 'flight' || type === 'train' || type === 'ground';
  // Transfers show an arrival; hotels span nights, so they show a check-out.
  const showEnd = typeHasEnd(type);

  return (
    <Stack spacing={2} sx={{ pt: 1 }}>
      <FormControl fullWidth>
        <InputLabel id="manual-type-label">Type</InputLabel>
        <Select
          labelId="manual-type-label"
          label="Type"
          value={type}
          onChange={(e) => setType(e.target.value as PlanType)}
        >
          {PLAN_TYPES.map((t) => (
            <MenuItem key={t} value={t}>
              <Stack direction="row" spacing={1} alignItems="center">
                <PlanTypeIcon type={t} fontSize="small" />
                <span>{planTypeLabel(t)}</span>
              </Stack>
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      <TextField
        label="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        required
        placeholder={isFlight ? 'e.g. BA286 to Lisbon' : `e.g. ${placeholderFor(type)}`}
        fullWidth
      />

      {isFlight && (
        <TextField
          label="Flight number (optional)"
          value={ident}
          onChange={(e) => setIdent(e.target.value)}
          placeholder="e.g. BA286"
          inputProps={{ style: { textTransform: 'uppercase' } }}
          helperText="Schedule and airports are looked up from the flight database when available."
          fullWidth
        />
      )}

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          label={startFieldLabel(type)}
          value={startLabel}
          onChange={(e) => setStartLabel(e.target.value)}
          fullWidth
        />
        {isTransfer && (
          <TextField
            label="To"
            value={endLabel}
            onChange={(e) => setEndLabel(e.target.value)}
            fullWidth
          />
        )}
      </Stack>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          label={`${startFieldLabel(type)} address`}
          value={startAddress}
          onChange={(e) => setStartAddress(e.target.value)}
          placeholder="optional — used for the map"
          fullWidth
        />
        {isTransfer && (
          <TextField
            label="To address"
            value={endAddress}
            onChange={(e) => setEndAddress(e.target.value)}
            placeholder="optional"
            fullWidth
          />
        )}
      </Stack>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <Stack spacing={1} sx={{ flexGrow: 1 }}>
          <DateTimePicker
            label={startTimeLabel(type)}
            value={startsAt}
            onChange={setStartsAt}
            ampm={false}
          />
          {!isFlight && (
            <TimezoneSelect
              label="Time zone"
              value={startTzPicked ?? startTzGuess}
              onChange={setStartTzPicked}
              placeholder="Not known"
              helperText={startTzPicked === null && startTzGuess ? 'Guessed from the trip' : undefined}
            />
          )}
        </Stack>
        {showEnd && (
          <Stack spacing={1} sx={{ flexGrow: 1 }}>
            <DateTimePicker
              label={endTimeLabel(type)}
              value={endsAt}
              onChange={setEndsAt}
              ampm={false}
              referenceDate={startsAt ?? undefined}
            />
            {!isFlight && (
              <TimezoneSelect
                label="Time zone"
                value={endTzPicked ?? endTzGuess}
                onChange={setEndTzPicked}
                placeholder="Not known"
                helperText={
                  endTzPicked === null && endTzGuess
                    ? endSharesStartZone && startTzPicked !== null
                      ? 'Same as the start'
                      : 'Guessed from the trip'
                    : undefined
                }
              />
            )}
          </Stack>
        )}
      </Stack>

      {type === 'hotel' && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <Autocomplete
            freeSolo
            options={ACCOMMODATION_KINDS}
            value={hotelKind}
            inputValue={hotelKind}
            onInputChange={(_, v) => setHotelKind(v)}
            onChange={(_, v) => setHotelKind(v ?? '')}
            sx={{ flexGrow: 1 }}
            renderInput={(params) => <TextField {...params} label="Kind (optional)" />}
          />
          <TextField
            label="Room / pitch (optional)"
            value={roomType}
            onChange={(e) => setRoomType(e.target.value)}
            sx={{ flexGrow: 1 }}
          />
          <TextField
            label="Guests"
            type="number"
            value={guests}
            onChange={(e) => setGuests(e.target.value)}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
            sx={{ width: { xs: '100%', sm: 110 } }}
          />
          <TextField
            label="Phone (optional)"
            type="tel"
            value={hotelPhone}
            onChange={(e) => setHotelPhone(e.target.value)}
            sx={{ flexGrow: 1 }}
          />
        </Stack>
      )}

      {type === 'train' && (
        <>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Operator (optional)"
              value={trainOperator}
              onChange={(e) => setTrainOperator(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Service no. (optional)"
              value={serviceNo}
              onChange={(e) => setServiceNo(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Class"
              value={trainClass}
              onChange={(e) => setTrainClass(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Coach"
              value={coach}
              onChange={(e) => setCoach(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Seat"
              value={seat}
              onChange={(e) => setSeat(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Platform"
              value={platform}
              onChange={(e) => setPlatform(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
          </Stack>
        </>
      )}

      {type === 'ground' && (
        <>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Provider (optional)"
              value={groundProvider}
              onChange={(e) => setGroundProvider(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Phone (optional)"
              type="tel"
              value={groundPhone}
              onChange={(e) => setGroundPhone(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Vehicle (optional)"
              value={vehicle}
              onChange={(e) => setVehicle(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Driver (optional)"
              value={driver}
              onChange={(e) => setDriver(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Passengers"
              type="number"
              value={pax}
              onChange={(e) => setPax(e.target.value)}
              slotProps={{ htmlInput: { min: 0, step: 1 } }}
              sx={{ width: { xs: '100%', sm: 130 } }}
            />
          </Stack>
        </>
      )}

      {type === 'dining' && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField
            label="Reservation name (optional)"
            value={reservationName}
            onChange={(e) => setReservationName(e.target.value)}
            sx={{ flexGrow: 1 }}
          />
          <TextField
            label="Party size"
            type="number"
            value={partySize}
            onChange={(e) => setPartySize(e.target.value)}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
            sx={{ width: { xs: '100%', sm: 120 } }}
          />
          <TextField
            label="Phone (optional)"
            type="tel"
            value={diningPhone}
            onChange={(e) => setDiningPhone(e.target.value)}
            sx={{ flexGrow: 1 }}
          />
        </Stack>
      )}

      {type === 'excursion' && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField
            label="Provider (optional)"
            value={excursionProvider}
            onChange={(e) => setExcursionProvider(e.target.value)}
            sx={{ flexGrow: 1 }}
          />
          <TextField
            label="Tickets"
            type="number"
            value={ticketCount}
            onChange={(e) => setTicketCount(e.target.value)}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
            sx={{ width: { xs: '100%', sm: 120 } }}
          />
        </Stack>
      )}

      {type === 'vehicle_hire' && (
        <>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Category (optional)"
              value={hireCategory}
              onChange={(e) => setHireCategory(e.target.value)}
              placeholder="e.g. Standard SUV"
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Vehicle (optional)"
              value={hireVehicle}
              onChange={(e) => setHireVehicle(e.target.value)}
              placeholder="e.g. VW Tiguan or similar"
              sx={{ flexGrow: 1 }}
            />
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Transmission (optional)"
              value={hireTransmission}
              onChange={(e) => setHireTransmission(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Fuel policy (optional)"
              value={hireFuelPolicy}
              onChange={(e) => setHireFuelPolicy(e.target.value)}
              placeholder="e.g. Same to same"
              sx={{ flexGrow: 1 }}
            />
          </Stack>
          <TextField
            label="Mileage (optional)"
            value={hireMileage}
            onChange={(e) => setHireMileage(e.target.value)}
            placeholder="e.g. Unlimited"
            fullWidth
          />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Excess (optional)"
              type="number"
              value={excessAmount}
              onChange={(e) => setExcessAmount(e.target.value)}
              slotProps={{ htmlInput: { min: 0, step: '0.01' } }}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Excess currency"
              value={excessCurrency}
              onChange={(e) => setExcessCurrency(e.target.value)}
              placeholder="GBP"
              slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
              sx={{ width: { xs: '100%', sm: 120 } }}
            />
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Deposit (optional)"
              type="number"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              slotProps={{ htmlInput: { min: 0, step: '0.01' } }}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Deposit currency"
              value={depositCurrency}
              onChange={(e) => setDepositCurrency(e.target.value)}
              placeholder="GBP"
              slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
              sx={{ width: { xs: '100%', sm: 120 } }}
            />
          </Stack>
        </>
      )}

      {type === 'parking' && (
        <>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Operator (optional)"
              value={parkingOperator}
              onChange={(e) => setParkingOperator(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              select
              label="Service (optional)"
              value={parkingService}
              onChange={(e) => setParkingService(e.target.value)}
              sx={{ flexGrow: 1 }}
            >
              <MenuItem value="">
                <em>Not stated</em>
              </MenuItem>
              {PARKING_SERVICES.map((s) => (
                <MenuItem key={s} value={s}>
                  {s}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Terminal (optional)"
              value={parkingTerminal}
              onChange={(e) => setParkingTerminal(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Level, zone or bay (optional)"
              value={parkingBay}
              onChange={(e) => setParkingBay(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Entry code or PIN (optional)"
              value={parkingEntryCode}
              onChange={(e) => setParkingEntryCode(e.target.value)}
              sx={{ flexGrow: 1 }}
            />
            <TextField
              label="Vehicle registration (optional)"
              value={parkingRegistration}
              onChange={(e) => setParkingRegistration(e.target.value)}
              slotProps={{ htmlInput: { style: { textTransform: 'uppercase' } } }}
              sx={{ flexGrow: 1 }}
            />
          </Stack>
        </>
      )}

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          label={isIceCream ? 'Reservation name (optional)' : 'Confirmation ref (optional)'}
          value={confRef}
          onChange={(e) => setConfRef(e.target.value)}
          fullWidth
        />
        {!isIceCream && (
          <TextField
            label="Ticket number (optional)"
            value={ticketNumber}
            onChange={(e) => setTicketNumber(e.target.value)}
            fullWidth
          />
        )}
      </Stack>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          label="Cost (optional)"
          type="number"
          value={cost}
          onChange={(e) => setCost(e.target.value)}
          slotProps={{ htmlInput: { min: 0, step: '0.01' } }}
          sx={{ flexGrow: 1 }}
        />
        <TextField
          label="Currency"
          value={currency}
          onChange={(e) => setCurrency(e.target.value)}
          placeholder="GBP"
          slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
          sx={{ width: { xs: '100%', sm: 120 } }}
        />
      </Stack>

      {!isIceCream && (
        <TextField
          label="Supplier (optional)"
          value={supplierName}
          onChange={(e) => setSupplierName(e.target.value)}
          placeholder="Who the booking is with, e.g. British Airways"
          fullWidth
        />
      )}

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          label="Contact email (optional)"
          type="email"
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
          fullWidth
        />
        <TextField
          label="Contact phone (optional)"
          type="tel"
          value={contactPhone}
          onChange={(e) => setContactPhone(e.target.value)}
          fullWidth
        />
      </Stack>

      <TextField
        label="Website (optional)"
        type="url"
        value={website}
        onChange={(e) => setWebsite(e.target.value)}
        placeholder="https://…"
        fullWidth
      />

      <TextField
        label="Notes (optional)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        multiline
        rows={2}
        fullWidth
      />

      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button variant="contained" onClick={submit} disabled={!canSubmit}>
          Add plan
        </Button>
      </Box>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Paste / Upload tabs — collect text, hand it to ingest().
// ---------------------------------------------------------------------------

interface IngestTabProps {
  disabled: boolean;
  onIngest: (text: string) => void;
}

function PasteTab({ disabled, onIngest }: IngestTabProps) {
  const [text, setText] = useState('');
  return (
    <Stack spacing={2} sx={{ pt: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Paste any confirmation text — a forwarded itinerary, a hotel email body, the taxi firm’s
        reply — and Aerly will extract the plan for you to confirm.
      </Typography>
      <TextField
        label="Confirmation text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        multiline
        rows={8}
        fullWidth
        placeholder="Paste here…"
      />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button
          variant="contained"
          onClick={() => onIngest(text)}
          disabled={disabled || text.trim() === ''}
        >
          Extract plan
        </Button>
      </Box>
    </Stack>
  );
}

interface UploadTabProps {
  disabled: boolean;
  /** Sends the chosen file bytes (PDF/binary) and/or inlined text to ingest. */
  onIngest: (payload: { text?: string; file?: File }) => void;
}

function UploadTab({ disabled, onIngest }: UploadTabProps) {
  const [file, setFile] = useState<File | null>(null);
  // For text-ish documents we also read the contents inline so a degraded /
  // text-only extractor still has something to work with; binary tickets (PDF)
  // are sent as the file and handled by the backend's document extractor.
  const [text, setText] = useState('');

  const onFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    setFile(chosen);
    if (/text|message|json/.test(chosen.type) || /\.(txt|eml|md)$/i.test(chosen.name)) {
      try {
        setText(await chosen.text());
      } catch {
        setText('');
      }
    } else {
      setText('');
    }
  };

  return (
    <Stack spacing={2} sx={{ pt: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Drop in a ticket or confirmation (PDF, email, or text) — or a TripIt or Kayak calendar
        export (.ics) — and Aerly will extract the plans for you to confirm.
      </Typography>
      <Button variant="outlined" component="label">
        Choose file
        <input
          type="file"
          hidden
          accept=".pdf,.txt,.eml,.md,.ics,application/pdf,text/plain,message/rfc822,text/calendar"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
      </Button>
      {file && (
        <Typography variant="caption" color="text.secondary">
          Selected: {file.name}
        </Typography>
      )}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button
          variant="contained"
          onClick={() => onIngest({ file: file ?? undefined, text: text.trim() || undefined })}
          disabled={disabled || file === null}
        >
          Extract plan
        </Button>
      </Box>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// From email tab — show the forwarding address the backend exposes.
// ---------------------------------------------------------------------------

function EmailTab({ enabled, address }: { enabled: boolean; address?: string }) {
  if (!enabled || !address) {
    return (
      <Alert severity="info" variant="outlined" sx={{ mt: 1 }}>
        Email forwarding isn’t enabled on this server. Use Paste text or Upload to add a
        confirmation, or add the plan manually.
      </Alert>
    );
  }
  return (
    <Stack spacing={2} sx={{ pt: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Forward any booking confirmation to the address below and Aerly will extract the plan and
        file it into the trip whose dates best fit — you can move it afterwards if the guess is off.
      </Typography>
      <Alert severity="info" variant="outlined">
        <Stack spacing={0.5}>
          <Typography variant="body2">Forward confirmations to:</Typography>
          <Link href={`mailto:${address}`} sx={{ fontWeight: 600, wordBreak: 'break-all' }}>
            {address}
          </Link>
        </Stack>
      </Alert>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Confirm step — edit + accept the proposed plans.
// ---------------------------------------------------------------------------

interface ConfirmStepProps {
  proposals: ProposedPlan[];
  onCancel: () => void;
  onConfirm: (plans: ConfirmPlanInput[]) => void;
  busy: boolean;
}

/** Per-proposal editable state in the confirm step. `accepted` toggles whether
 * a proposal is committed; `applySupersede` chooses, for a proposed
 * supersession, whether to replace the matched existing part or add alongside. */
interface DraftPlan {
  type: PlanType;
  title: string;
  confirmation_ref: string;
  ticket_number: string;
  notes: string;
  /** Editable cost as a free string so the field can be cleared; parsed on confirm. */
  cost: string;
  cost_currency: string;
  supplier_name: string;
  contact_email: string;
  contact_phone: string;
  website: string;
  confidence: number;
  parts: PlanPartInput[];
  supersedes_part_id?: number;
  accepted: boolean;
  applySupersede: boolean;
}

// A proposal's flight carries provider-resolved, read-only data (gate,
// terminal, aircraft, baggage belt, the resolved flag and live positions) that
// the poller fills in and keeps fresh. None of it is part of the create/confirm
// write contract, and echoing it back trips the server's strict json decoder
// (DisallowUnknownFields → "unknown field origin_gate"). Send only the editable
// identifiers; the server resolves the rest after the plan lands.
function toFlightInput(f: Partial<FlightDetail>): Partial<FlightDetail> {
  return {
    ident: f.ident,
    icao24: f.icao24,
    callsign: f.callsign,
    scheduled_out: f.scheduled_out,
    scheduled_in: f.scheduled_in,
    estimated_out: f.estimated_out,
    estimated_in: f.estimated_in,
    actual_out: f.actual_out,
    actual_in: f.actual_in,
    origin_iata: f.origin_iata,
    dest_iata: f.dest_iata,
    flight_status: f.flight_status,
  };
}

// Likewise a hotel proposal carries derived checkin_suggested/checkout_suggested
// that the server computes and won't accept back.
function toHotelInput(h: Partial<HotelDetail>): Partial<HotelDetail> {
  return {
    property_name: h.property_name,
    address: h.address,
    phone: h.phone,
    kind: h.kind,
    room_type: h.room_type,
    guests: h.guests,
    standard_checkin: h.standard_checkin,
    standard_checkout: h.standard_checkout,
  };
}

function toDraft(p: ProposedPlan): DraftPlan {
  return {
    type: p.type,
    title: p.title,
    confirmation_ref: p.confirmation_ref,
    ticket_number: p.ticket_number ?? '',
    notes: p.notes,
    cost: p.cost_amount != null ? String(p.cost_amount) : '',
    cost_currency: p.cost_currency ?? '',
    supplier_name: p.supplier_name ?? '',
    contact_email: p.contact_email ?? '',
    contact_phone: p.contact_phone ?? '',
    website: p.website ?? '',
    confidence: p.confidence,
    parts: p.parts.map((part) => ({
      type: part.type,
      seq: part.seq,
      starts_at: part.starts_at,
      ends_at: part.ends_at,
      start_tz: part.start_tz || undefined,
      end_tz: part.end_tz || undefined,
      start_tz_source: part.start_tz_source || undefined,
      end_tz_source: part.end_tz_source || undefined,
      start_label: part.start_label || undefined,
      start_lat: part.start_lat,
      start_lon: part.start_lon,
      start_address: part.start_address || undefined,
      end_label: part.end_label || undefined,
      end_lat: part.end_lat,
      end_lon: part.end_lon,
      end_address: part.end_address || undefined,
      flight: part.flight && toFlightInput(part.flight),
      hotel: part.hotel && toHotelInput(part.hotel),
      train: part.train,
      ground: part.ground,
      vehicle_hire: part.vehicle_hire,
      parking: part.parking,
      dining: part.dining,
      excursion: part.excursion,
      ice_cream: part.ice_cream,
    })),
    supersedes_part_id: p.supersedes_part_id,
    accepted: true,
    applySupersede: p.supersedes_part_id != null,
  };
}

function ConfirmStep({ proposals, onCancel, onConfirm, busy }: ConfirmStepProps) {
  const [drafts, setDrafts] = useState<DraftPlan[]>(() => proposals.map(toDraft));

  // Re-seed the editable drafts when a fresh set of proposals arrives. The
  // useState initializer only runs on first mount, and ConfirmStep stays
  // mounted across the confirm phase; `proposals` is stable store state whose
  // identity changes only on a new ingest, so this resets exactly then.
  useEffect(() => {
    setDrafts(proposals.map(toDraft));
  }, [proposals]);

  const update = (idx: number, patch: Partial<DraftPlan>) => {
    setDrafts((ds) => ds.map((d, i) => (i === idx ? { ...d, ...patch } : d)));
  };

  const acceptedCount = useMemo(() => drafts.filter((d) => d.accepted).length, [drafts]);

  const confirm = () => {
    const plans: ConfirmPlanInput[] = drafts
      .filter((d) => d.accepted)
      .map((d) => {
        const costNum = d.cost.trim() === '' ? undefined : Number(d.cost);
        return {
          type: d.type,
          title: d.title.trim(),
          confirmation_ref: d.confirmation_ref.trim() || undefined,
          ticket_number: d.ticket_number.trim() || undefined,
          notes: d.notes.trim() || undefined,
          cost_amount: costNum != null && !Number.isNaN(costNum) ? costNum : undefined,
          cost_currency: d.cost_currency.trim().toUpperCase() || undefined,
          supplier_name: d.supplier_name.trim() || undefined,
          contact_email: d.contact_email.trim() || undefined,
          contact_phone: d.contact_phone.trim() || undefined,
          website: d.website.trim() || undefined,
          parts: d.parts,
          // Only carry the supersession when the user kept "replace existing".
          supersedes_part_id: d.applySupersede ? d.supersedes_part_id : undefined,
        };
      });
    onConfirm(plans);
  };

  if (proposals.length === 0) {
    return (
      <Stack spacing={2}>
        <Alert severity="warning" variant="outlined">
          Aerly couldn’t find any plans in that. Try a different paste or upload, or add the plan
          manually.
        </Alert>
        <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button onClick={onCancel}>Back</Button>
        </Box>
      </Stack>
    );
  }

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Review what Aerly extracted. Edit anything that’s off, then add the plans you want. Items
        flagged as uncertain are worth a second look.
      </Typography>

      {drafts.map((d, idx) => (
        <Box
          key={idx}
          data-testid={`proposal-${idx}`}
          sx={{
            border: 1,
            borderColor: d.accepted ? 'divider' : 'action.disabledBackground',
            borderRadius: 1,
            p: 2,
            opacity: d.accepted ? 1 : 0.6,
          }}
        >
          <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
            <PlanTypeIcon type={d.type} fontSize="small" />
            <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
              {planTypeLabel(d.type)}
              {d.parts.length > 1 ? ` · ${d.parts.length} parts` : ''}
            </Typography>
            {d.confidence < LOW_CONFIDENCE && (
              <Chip
                label="Low confidence — please check"
                size="small"
                color="warning"
                variant="outlined"
              />
            )}
          </Stack>

          {d.supersedes_part_id != null && (
            <Alert severity="warning" variant="outlined" sx={{ mb: 1.5 }}>
              <Stack spacing={1}>
                <Typography variant="body2">
                  This looks like a rebooking that replaces an existing plan part (#
                  {d.supersedes_part_id}).
                </Typography>
                <FormControl size="small">
                  <Select
                    value={d.applySupersede ? 'replace' : 'keep'}
                    onChange={(e) => update(idx, { applySupersede: e.target.value === 'replace' })}
                    aria-label="Supersession choice"
                  >
                    <MenuItem value="replace">Replace the existing part</MenuItem>
                    <MenuItem value="keep">Add as a new part, keep the existing</MenuItem>
                  </Select>
                </FormControl>
              </Stack>
            </Alert>
          )}

          <Stack spacing={1.5}>
            <TextField
              label="Title"
              value={d.title}
              onChange={(e) => update(idx, { title: e.target.value })}
              size="small"
              fullWidth
              disabled={!d.accepted}
            />
            <TextField
              label="Confirmation ref"
              value={d.confirmation_ref}
              onChange={(e) => update(idx, { confirmation_ref: e.target.value })}
              size="small"
              fullWidth
              disabled={!d.accepted}
            />
            <TextField
              label="Ticket number"
              value={d.ticket_number}
              onChange={(e) => update(idx, { ticket_number: e.target.value })}
              size="small"
              fullWidth
              disabled={!d.accepted}
            />
            <Stack direction="row" spacing={1}>
              <TextField
                label="Cost"
                type="number"
                value={d.cost}
                onChange={(e) => update(idx, { cost: e.target.value })}
                size="small"
                slotProps={{ htmlInput: { min: 0, step: '0.01' } }}
                disabled={!d.accepted}
                sx={{ flex: 2 }}
              />
              <TextField
                label="Currency"
                value={d.cost_currency}
                onChange={(e) => update(idx, { cost_currency: e.target.value })}
                size="small"
                placeholder="GBP"
                slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
                disabled={!d.accepted}
                sx={{ flex: 1 }}
              />
            </Stack>
            <TextField
              label="Supplier"
              value={d.supplier_name}
              onChange={(e) => update(idx, { supplier_name: e.target.value })}
              size="small"
              fullWidth
              disabled={!d.accepted}
            />
            <Stack direction="row" spacing={1}>
              <TextField
                label="Contact email"
                type="email"
                value={d.contact_email}
                onChange={(e) => update(idx, { contact_email: e.target.value })}
                size="small"
                fullWidth
                disabled={!d.accepted}
              />
              <TextField
                label="Contact phone"
                type="tel"
                value={d.contact_phone}
                onChange={(e) => update(idx, { contact_phone: e.target.value })}
                size="small"
                fullWidth
                disabled={!d.accepted}
              />
            </Stack>
            <TextField
              label="Website"
              type="url"
              value={d.website}
              onChange={(e) => update(idx, { website: e.target.value })}
              size="small"
              fullWidth
              placeholder="https://…"
              disabled={!d.accepted}
            />
            <TextField
              label="Notes"
              value={d.notes}
              onChange={(e) => update(idx, { notes: e.target.value })}
              size="small"
              fullWidth
              multiline
              disabled={!d.accepted}
            />
            {d.parts.map((part, pIdx) => (
              <Box key={pIdx} sx={{ pl: 1, borderLeft: 2, borderColor: 'divider' }}>
                <Typography variant="caption" color="text.secondary">
                  {fmtPartPlaces(part.type, part.start_label, part.end_label) ||
                    planTypeLabel(part.type)}
                  {part.starts_at ? partDatePreview({ ...part, starts_at: part.starts_at }) : ''}
                </Typography>
              </Box>
            ))}
          </Stack>

          <Divider sx={{ my: 1.5 }} />
          <Button
            size="small"
            onClick={() => update(idx, { accepted: !d.accepted })}
            color={d.accepted ? 'inherit' : 'primary'}
          >
            {d.accepted ? 'Skip this one' : 'Include this one'}
          </Button>
        </Box>
      ))}

      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
        <Button onClick={onCancel} disabled={busy}>
          Back
        </Button>
        <Button variant="contained" onClick={confirm} disabled={busy || acceptedCount === 0}>
          {acceptedCount > 1 ? `Add ${acceptedCount} plans` : 'Add plan'}
        </Button>
      </Box>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** The next full hour, or the trip's start when that's still ahead. */
function defaultStart(tripStart: Date | null): Date {
  const d = new Date();
  d.setHours(d.getHours() + 1, 0, 0, 0);
  return tripStart && d < tripStart ? new Date(tripStart) : d;
}

/** Parse an optional count field into a non-negative integer, or undefined when
 * blank/invalid (the field is then omitted from the create payload). */
function parseCount(v: string): number | undefined {
  const t = v.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
}

/** Parse an optional money amount (fractional allowed, unlike parseCount): a
 * finite, non-negative number, else undefined (blank or invalid — omitted
 * rather than sent as 0). */
function parseAmount(v: string): number | undefined {
  const t = v.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** The trailing date suffix for a part in the confirmation preview, read in the
 * part's own zone as everywhere else. A banded type (hotel, vehicle_hire,
 * parking)
 * shows its opening and closing wording and days (bandEdgeLabels), so a hire's
 * return isn't dropped; every other type shows its start in full. An
 * unparseable instant is shown as the raw string. */
function partDatePreview(part: {
  type: PlanType;
  starts_at: string;
  ends_at?: string;
  start_tz?: string;
  end_tz?: string;
  start_tz_source?: TZSource;
  end_tz_source?: TZSource;
}): string {
  const start = blockFor(part.starts_at, part.start_tz ?? '', part.start_tz_source);
  const labels = bandEdgeLabels(part.type);
  if (labels) {
    const [openLabel, closeLabel] = labels;
    const end = part.ends_at
      ? blockFor(part.ends_at, part.end_tz ?? '', part.end_tz_source)
      : null;
    return ` · ${openLabel} ${fmtDate(start) || part.starts_at}${
      end ? ` · ${closeLabel} ${fmtDate(end) || part.ends_at}` : ''
    }`;
  }
  return ` · ${fmtFull(start) || part.starts_at}`;
}

function placeholderFor(type: PlanType): string {
  switch (type) {
    case 'hotel':
      return 'Glen Nevis campsite';
    case 'train':
      return 'Eurostar to Paris';
    case 'ground':
      return 'Airport transfer';
    case 'vehicle_hire':
      return 'Hertz car hire';
    case 'parking':
      return 'Airport long stay parking';
    case 'dining':
      return 'Dinner at Belcanto';
    case 'excursion':
      return 'Walking tour';
    case 'ice_cream':
      return 'Gelato at Giolitti';
    case 'meeting':
      return 'Team stand-up';
    case 'event':
      return 'Opening keynote';
    default:
      return planTypeLabel(type);
  }
}

function startFieldLabel(type: PlanType): string {
  switch (type) {
    case 'flight':
    case 'train':
    case 'ground':
      return 'From';
    case 'hotel':
      return 'Place';
    case 'vehicle_hire':
      return 'Pickup location';
    case 'parking':
      return 'Car park';
    default:
      return 'Location';
  }
}

function startTimeLabel(type: PlanType): string {
  switch (type) {
    case 'hotel':
      return 'Check-in';
    case 'vehicle_hire':
      return 'Pickup';
    case 'parking':
      return 'Park';
    case 'dining':
    case 'excursion':
    case 'ice_cream':
    case 'meeting':
    case 'event':
      return 'Time';
    default:
      return 'Departs';
  }
}

function endTimeLabel(type: PlanType): string {
  switch (type) {
    case 'hotel':
      return 'Check-out';
    case 'vehicle_hire':
      return 'Return';
    case 'parking':
      return 'Collect';
    default:
      return 'Arrives';
  }
}
