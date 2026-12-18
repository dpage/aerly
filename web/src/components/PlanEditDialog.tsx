import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../state/helpers';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  MenuItem,
  Rating,
  Stack,
  TextField,
  Typography,
} from '@mui/material';

import type {
  Plan,
  PlanLinkInput,
  PlanPart,
  TZSource,
  UpdatePlanInput,
  UpdatePlanPartInput,
} from '../api/types';
import PlanAttachments from './PlanAttachments';
import PlanLinksEditor from './PlanLinksEditor';
import { cleanLinks, isHttpUrl, linksChanged } from '../lib/plan-links';
import TimezoneSelect from './TimezoneSelect';
import { DateTimePicker } from '@mui/x-date-pickers/DateTimePicker';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterLuxon } from '@mui/x-date-pickers/AdapterLuxon';
import { DateTime, IANAZone } from 'luxon';
import { useStore } from '../state/store';
import { useOnlineStatus } from '../pwa';
import { endUnlocated, isUnlocated, parseLatLon, startUnlocated } from '../lib/geo';
import { coordsFromText, isMapsUrl } from '../lib/maps-url';
import { MAPS_NO_COORDS, resolveCoordsFromInput } from '../lib/resolve-coords';
import {
  ACCOMMODATION_KINDS,
  isTransferType,
  PARKING_SERVICES,
  planTypeLabel,
  splitLocal,
  timetableZone,
  typeHasEnd,
  zonedTimeToUtc,
} from '../lib/trip-format';

interface Props {
  open: boolean;
  plan: Plan;
  onClose: () => void;
}

/** Editable fields for one endpoint (start or end) of a part. */
interface EndForm {
  label: string;
  address: string;
  date: string;
  time: string;
  tz: string;
  /** Manual "lat, lng" override, '' when the location is address-derived. */
  coords: string;
}

/** A flight part's editable route/identity. `resolved` mirrors the provider
 * state: the IATA fields are editable only when it's false. */
interface FlightForm {
  ident: string;
  originIata: string;
  destIata: string;
  resolved: boolean;
}

/** An ice cream stop's editable rating (0–5 stars) and what-was-ordered note. */
interface IceCreamForm {
  rating: number;
  whatOrdered: string;
}

/** The editable per-type detail for the remaining plan types. Numbers are held
 * as strings so the field can be cleared while editing; parsed on save. */
interface HotelForm {
  kind: string;
  phone: string;
  roomType: string;
  guests: string;
}

interface TrainForm {
  operator: string;
  serviceNo: string;
  coach: string;
  seat: string;
  cls: string;
  platform: string;
}

interface GroundForm {
  provider: string;
  phone: string;
  vehicle: string;
  driver: string;
  pax: string;
}

interface DiningForm {
  reservationName: string;
  partySize: string;
  phone: string;
}

interface ExcursionForm {
  provider: string;
  ticketCount: string;
}

/** A vehicle hire's editable detail. The excess/deposit amounts are held as
 * strings (like every other numeric field here) so the box can be cleared
 * while editing; each carries its own currency, which need not match the
 * plan's booking currency. Blank means "leave unstated", not zero. */
interface VehicleHireForm {
  category: string;
  vehicle: string;
  transmission: string;
  fuelPolicy: string;
  mileage: string;
  excessAmount: string;
  excessCurrency: string;
  depositAmount: string;
  depositCurrency: string;
}

/** A parking booking's editable detail. The car park's name is the part's
 * "Where" field (start_label), mirrored into car_park on save, as a hotel's
 * name is. */
interface ParkingForm {
  operator: string;
  terminal: string;
  bay: string;
  entryCode: string;
  service: string;
  registration: string;
}

interface PartForm {
  start: EndForm;
  end: EndForm;
  flight?: FlightForm;
  iceCream?: IceCreamForm;
  hotel?: HotelForm;
  train?: TrainForm;
  ground?: GroundForm;
  dining?: DiningForm;
  excursion?: ExcursionForm;
  vehicleHire?: VehicleHireForm;
  parking?: ParkingForm;
}

function endForm(
  label: string,
  address: string,
  iso: string | undefined,
  tz: string,
  lat: number | undefined,
  lon: number | undefined,
): EndForm {
  const { date, time } = iso ? splitLocal(iso, tz) : { date: '', time: '' };
  const coords = lat != null && lon != null ? `${lat}, ${lon}` : '';
  return { label, address, date, time, tz, coords };
}

function partForm(part: PlanPart): PartForm {
  // The form edits the stored timetable digits, so each end's zone is its own
  // stored zone (timetableZone), never its block's: blank for floating or
  // unknown digits. An end never borrows the start's zone.
  const startTz = timetableZone(part, 'start');
  const endTz = timetableZone(part, 'end');
  return {
    start: endForm(
      part.start_label ?? '',
      part.start_address ?? '',
      part.starts_at,
      startTz,
      part.start_lat,
      part.start_lon,
    ),
    end: endForm(
      part.end_label ?? '',
      part.end_address ?? '',
      part.ends_at,
      endTz,
      part.end_lat,
      part.end_lon,
    ),
    flight:
      part.type === 'flight' && part.flight
        ? {
            ident: part.flight.ident ?? '',
            originIata: part.flight.origin_iata ?? '',
            destIata: part.flight.dest_iata ?? '',
            resolved: part.flight.resolved,
          }
        : undefined,
    iceCream:
      part.type === 'ice_cream'
        ? {
            rating: part.ice_cream?.rating ?? 0,
            whatOrdered: part.ice_cream?.what_ordered ?? '',
          }
        : undefined,
    hotel:
      part.type === 'hotel'
        ? {
            kind: part.hotel?.kind ?? '',
            phone: part.hotel?.phone ?? '',
            roomType: part.hotel?.room_type ?? '',
            guests: part.hotel?.guests != null ? String(part.hotel.guests) : '',
          }
        : undefined,
    train:
      part.type === 'train'
        ? {
            operator: part.train?.operator ?? '',
            serviceNo: part.train?.service_no ?? '',
            coach: part.train?.coach ?? '',
            seat: part.train?.seat ?? '',
            cls: part.train?.class ?? '',
            platform: part.train?.platform ?? '',
          }
        : undefined,
    ground:
      part.type === 'ground'
        ? {
            provider: part.ground?.provider ?? '',
            phone: part.ground?.phone ?? '',
            vehicle: part.ground?.vehicle ?? '',
            driver: part.ground?.driver ?? '',
            pax: part.ground?.pax != null ? String(part.ground.pax) : '',
          }
        : undefined,
    dining:
      part.type === 'dining'
        ? {
            reservationName: part.dining?.reservation_name ?? '',
            partySize: part.dining?.party_size != null ? String(part.dining.party_size) : '',
            phone: part.dining?.phone ?? '',
          }
        : undefined,
    excursion:
      part.type === 'excursion'
        ? {
            provider: part.excursion?.provider ?? '',
            ticketCount:
              part.excursion?.ticket_count != null ? String(part.excursion.ticket_count) : '',
          }
        : undefined,
    vehicleHire:
      part.type === 'vehicle_hire'
        ? {
            category: part.vehicle_hire?.category ?? '',
            vehicle: part.vehicle_hire?.vehicle ?? '',
            transmission: part.vehicle_hire?.transmission ?? '',
            fuelPolicy: part.vehicle_hire?.fuel_policy ?? '',
            mileage: part.vehicle_hire?.mileage ?? '',
            // Absent (not 0/'') when the source never stated a figure — see
            // VehicleHireForm's doc comment.
            excessAmount:
              part.vehicle_hire?.excess_amount != null
                ? String(part.vehicle_hire.excess_amount)
                : '',
            excessCurrency: part.vehicle_hire?.excess_currency ?? '',
            depositAmount:
              part.vehicle_hire?.deposit_amount != null
                ? String(part.vehicle_hire.deposit_amount)
                : '',
            depositCurrency: part.vehicle_hire?.deposit_currency ?? '',
          }
        : undefined,
    parking:
      part.type === 'parking'
        ? {
            operator: part.parking?.operator ?? '',
            terminal: part.parking?.terminal ?? '',
            bay: part.parking?.bay ?? '',
            entryCode: part.parking?.entry_code ?? '',
            service: part.parking?.service ?? '',
            registration: part.parking?.registration ?? '',
          }
        : undefined,
  };
}

/** Does this part have a meaningful "end" endpoint to edit — a transfer's
 * arrival or a hotel's check-out — or anything that already carries an end time?
 * Single-point plans (a dining reservation) show only a start. A hotel always
 * qualifies so a check-out can be added even when none was set at creation. */
function hasEnd(part: PlanPart): boolean {
  return typeHasEnd(part.type) || part.ends_at != null;
}

/** The source to send with a zone being written. A blank zone is floating (the
 * digits are wall-clock time). A zone the user changed is their own choice, so
 * confirmed. A zone left as it was keeps a confirmed or inferred source, so a
 * guessed zone is not silently upgraded to confirmed. Otherwise it is
 * undefined, as there is no source worth keeping (an older part with none, or
 * a floating or unknown one); timePatch settles that case. An unedited zone is
 * always the stored one, since partForm seeds it from part.*_tz through
 * timetableZone. */
function zoneSource(
  tz: string,
  edited: boolean,
  origSource?: TZSource,
): TZSource | undefined {
  if (tz === '') return 'floating';
  if (edited) return 'confirmed';
  return origSource === 'confirmed' || origSource === 'inferred' ? origSource : undefined;
}

/** The wall-clock time and zone fields to send for one end of a part, or {}
 * when its date, time and zone are all unchanged. The digits go as `*_local`
 * and the server resolves them in the zone, refusing a time the zone skips for
 * a clock change. The zone and its source always travel with the digits (the
 * server keeps the wall-clock time only when it knows the zone; a blank zone
 * is how floating is expressed). */
function timePatch(
  which: 'start' | 'end',
  f: EndForm,
  init: EndForm,
  origSource?: TZSource,
): UpdatePlanPartInput {
  if (f.date === init.date && f.time === init.time && f.tz === init.tz) return {};
  const local = f.date && f.time ? `${f.date}T${f.time}` : undefined;
  if (f.tz === init.tz && !local) return {};
  const src = zoneSource(f.tz, f.tz !== init.tz, origSource);
  // With digits being sent a source is mandatory, so an unchanged zone with
  // no usable source is a guess made on the part's behalf: inferred. Floating
  // and unknown both say there is no zone, which a zone being sent contradicts
  // (the server refuses a zone sent as floating).
  const source = src ?? (local ? 'inferred' : undefined);
  return {
    [`${which}_local`]: local,
    [`${which}_tz`]: f.tz,
    ...(source ? { [`${which}_tz_source`]: source } : {}),
  };
}

/** Diff a part's form against its initial snapshot into an update payload, or
 * null when nothing changed. Time fields are only sent when the local
 * date/time/tz actually changed, so an untouched part keeps its exact instant
 * (and a flight its second-precision schedule). */
function buildPatch(part: PlanPart, form: PartForm, init: PartForm): UpdatePlanPartInput | null {
  const patch: UpdatePlanPartInput = {};
  const s = form.start;
  const si = init.start;
  if (s.label !== si.label) patch.start_label = s.label.trim();
  if (s.address !== si.address) patch.start_address = s.address.trim();
  Object.assign(patch, timePatch('start', s, si, part.start_tz_source));
  // A changed coordinate override: a valid "lat, lng" pins the location (the
  // geocoder won't touch it); clearing it unpins, reverting to the address.
  // Invalid input is left for handleSave to reject before we get here.
  if (s.coords !== si.coords) {
    const c = coordsFromText(s.coords);
    if (c) {
      patch.start_lat = c.lat;
      patch.start_lon = c.lon;
      patch.start_coords_pinned = true;
    } else if (s.coords.trim() === '' && part.start_coords_pinned) {
      patch.start_coords_pinned = false;
    }
  }

  if (hasEnd(part)) {
    const e = form.end;
    const ei = init.end;
    if (e.label !== ei.label) patch.end_label = e.label.trim();
    if (e.address !== ei.address) patch.end_address = e.address.trim();
    Object.assign(patch, timePatch('end', e, ei, part.end_tz_source));
    if (e.coords !== ei.coords) {
      const c = coordsFromText(e.coords);
      if (c) {
        patch.end_lat = c.lat;
        patch.end_lon = c.lon;
        patch.end_coords_pinned = true;
      } else if (e.coords.trim() === '' && part.end_coords_pinned) {
        patch.end_coords_pinned = false;
      }
    }
  }

  // Flight route/identity. The ident is always editable (changing it re-resolves
  // server-side); the IATAs are sent only when the flight is unresolved, where
  // they're the user-owned route. Each is included only when actually changed.
  if (form.flight && init.flight) {
    const f = form.flight;
    const fi = init.flight;
    const flight: NonNullable<UpdatePlanPartInput['flight']> = {};
    if (f.ident.trim() !== fi.ident) flight.ident = f.ident.trim();
    if (!f.resolved) {
      if (f.originIata.trim().toUpperCase() !== fi.originIata)
        flight.origin_iata = f.originIata.trim().toUpperCase();
      if (f.destIata.trim().toUpperCase() !== fi.destIata)
        flight.dest_iata = f.destIata.trim().toUpperCase();
    }
    if (Object.keys(flight).length > 0) patch.flight = flight;
  }

  // Ice cream rating / what-ordered. Each field is sent only when it changed.
  if (form.iceCream && init.iceCream) {
    const c = form.iceCream;
    const ci = init.iceCream;
    const ice: NonNullable<UpdatePlanPartInput['ice_cream']> = {};
    if (c.rating !== ci.rating) ice.rating = c.rating;
    if (c.whatOrdered.trim() !== ci.whatOrdered.trim()) ice.what_ordered = c.whatOrdered.trim();
    if (Object.keys(ice).length > 0) patch.ice_cream = ice;
  }

  // The remaining per-type details. Each text field is sent only when changed
  // (trimmed); each count only when it changed to a valid non-negative number —
  // a count can be set or corrected but, like cost, not cleared back to unknown.
  if (form.hotel && init.hotel) {
    const h = form.hotel;
    const hi = init.hotel;
    const d: NonNullable<UpdatePlanPartInput['hotel']> = {};
    // The stay's name is the single "Place" field (start_label); mirror an edit
    // of it into property_name so the map detail's "Name" row stays in sync
    // rather than asking for the name twice.
    if (form.start.label.trim() !== init.start.label.trim())
      d.property_name = form.start.label.trim();
    if (h.kind.trim() !== hi.kind.trim()) d.kind = h.kind.trim();
    if (h.phone.trim() !== hi.phone.trim()) d.phone = h.phone.trim();
    if (h.roomType.trim() !== hi.roomType.trim()) d.room_type = h.roomType.trim();
    const guests = parseCount(h.guests);
    if (guests != null && h.guests.trim() !== hi.guests.trim()) d.guests = guests;
    if (Object.keys(d).length > 0) patch.hotel = d;
  }
  if (form.train && init.train) {
    const t = form.train;
    const ti = init.train;
    const d: NonNullable<UpdatePlanPartInput['train']> = {};
    if (t.operator.trim() !== ti.operator.trim()) d.operator = t.operator.trim();
    if (t.serviceNo.trim() !== ti.serviceNo.trim()) d.service_no = t.serviceNo.trim();
    if (t.coach.trim() !== ti.coach.trim()) d.coach = t.coach.trim();
    if (t.seat.trim() !== ti.seat.trim()) d.seat = t.seat.trim();
    if (t.cls.trim() !== ti.cls.trim()) d.class = t.cls.trim();
    if (t.platform.trim() !== ti.platform.trim()) d.platform = t.platform.trim();
    if (Object.keys(d).length > 0) patch.train = d;
  }
  if (form.ground && init.ground) {
    const g = form.ground;
    const gi = init.ground;
    const d: NonNullable<UpdatePlanPartInput['ground']> = {};
    if (g.provider.trim() !== gi.provider.trim()) d.provider = g.provider.trim();
    if (g.phone.trim() !== gi.phone.trim()) d.phone = g.phone.trim();
    if (g.vehicle.trim() !== gi.vehicle.trim()) d.vehicle = g.vehicle.trim();
    if (g.driver.trim() !== gi.driver.trim()) d.driver = g.driver.trim();
    const pax = parseCount(g.pax);
    if (pax != null && g.pax.trim() !== gi.pax.trim()) d.pax = pax;
    if (Object.keys(d).length > 0) patch.ground = d;
  }
  if (form.dining && init.dining) {
    const dn = form.dining;
    const di = init.dining;
    const d: NonNullable<UpdatePlanPartInput['dining']> = {};
    if (dn.reservationName.trim() !== di.reservationName.trim())
      d.reservation_name = dn.reservationName.trim();
    if (dn.phone.trim() !== di.phone.trim()) d.phone = dn.phone.trim();
    const partySize = parseCount(dn.partySize);
    if (partySize != null && dn.partySize.trim() !== di.partySize.trim()) d.party_size = partySize;
    if (Object.keys(d).length > 0) patch.dining = d;
  }
  if (form.excursion && init.excursion) {
    const e = form.excursion;
    const ei = init.excursion;
    const d: NonNullable<UpdatePlanPartInput['excursion']> = {};
    if (e.provider.trim() !== ei.provider.trim()) d.provider = e.provider.trim();
    const ticketCount = parseCount(e.ticketCount);
    if (ticketCount != null && e.ticketCount.trim() !== ei.ticketCount.trim())
      d.ticket_count = ticketCount;
    if (Object.keys(d).length > 0) patch.excursion = d;
  }
  // Vehicle hire. The excess/deposit amounts each keep their own currency and
  // are sent only when actually changed — a blank left untouched must never
  // become a sent 0 (unstated and a genuine zero excess are different facts,
  // the latter meaning the renter owes nothing on damage), so a valid parse
  // is required alongside the changed check, exactly like the other optional
  // numeric fields above.
  if (form.vehicleHire && init.vehicleHire) {
    const v = form.vehicleHire;
    const vi = init.vehicleHire;
    const d: NonNullable<UpdatePlanPartInput['vehicle_hire']> = {};
    if (v.category.trim() !== vi.category.trim()) d.category = v.category.trim();
    if (v.vehicle.trim() !== vi.vehicle.trim()) d.vehicle = v.vehicle.trim();
    if (v.transmission.trim() !== vi.transmission.trim()) d.transmission = v.transmission.trim();
    if (v.fuelPolicy.trim() !== vi.fuelPolicy.trim()) d.fuel_policy = v.fuelPolicy.trim();
    if (v.mileage.trim() !== vi.mileage.trim()) d.mileage = v.mileage.trim();
    const excessAmount = parseAmount(v.excessAmount);
    if (excessAmount != null && v.excessAmount.trim() !== vi.excessAmount.trim())
      d.excess_amount = excessAmount;
    if (v.excessCurrency.trim().toUpperCase() !== vi.excessCurrency.trim().toUpperCase())
      d.excess_currency = v.excessCurrency.trim().toUpperCase();
    const depositAmount = parseAmount(v.depositAmount);
    if (depositAmount != null && v.depositAmount.trim() !== vi.depositAmount.trim())
      d.deposit_amount = depositAmount;
    if (v.depositCurrency.trim().toUpperCase() !== vi.depositCurrency.trim().toUpperCase())
      d.deposit_currency = v.depositCurrency.trim().toUpperCase();
    if (Object.keys(d).length > 0) patch.vehicle_hire = d;
  }
  if (form.parking && init.parking) {
    const pk = form.parking;
    const pi = init.parking;
    const d: NonNullable<UpdatePlanPartInput['parking']> = {};
    // As for a hotel, the car park's name is the single "Where" field.
    if (form.start.label.trim() !== init.start.label.trim()) d.car_park = form.start.label.trim();
    if (pk.operator.trim() !== pi.operator.trim()) d.operator = pk.operator.trim();
    if (pk.terminal.trim() !== pi.terminal.trim()) d.terminal = pk.terminal.trim();
    if (pk.bay.trim() !== pi.bay.trim()) d.bay = pk.bay.trim();
    if (pk.entryCode.trim() !== pi.entryCode.trim()) d.entry_code = pk.entryCode.trim();
    if (pk.service !== pi.service) d.service = pk.service;
    if (pk.registration.trim().toUpperCase() !== pi.registration.trim().toUpperCase())
      d.registration = pk.registration.trim().toUpperCase();
    if (Object.keys(d).length > 0) patch.parking = d;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/** Parse an optional count field: a finite, non-negative integer, else
 * undefined (blank or invalid — left unchanged on save). */
function parseCount(v: string): number | undefined {
  const t = v.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
}

/** Parse an optional money amount: a finite, non-negative number (fractional
 * allowed, unlike parseCount), else undefined (blank or invalid — left
 * unchanged on save). A parsed 0 is a real value ("no excess"), not "blank". */
function parseAmount(v: string): number | undefined {
  const t = v.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** The editor's starting link rows: the plan's saved links (issue #109). */
function linkRows(plan: Plan): PlanLinkInput[] {
  return (plan.links ?? []).map((l) => ({ title: l.title, url: l.url }));
}

/** Edit a plan's title / confirmation / notes plus every part's schedule and
 * places — date/time/timezone and start/end label + address for each endpoint
 * (PRD §6.4). Moving a plan to another trip is a separate action (see
 * MovePlanDialog). Owner/editor only, gated by the caller. */
export default function PlanEditDialog({ open, plan, onClose }: Props) {
  const updatePlan = useStore((s) => s.updatePlan);
  const updatePlanPart = useStore((s) => s.updatePlanPart);
  const splitPlanPart = useStore((s) => s.splitPlanPart);
  const setError = useStore((s) => s.setError);
  const setNotice = useStore((s) => s.setNotice);
  const me = useStore((s) => s.me);
  // The signed-in user's pinned home coordinates, offered as a one-tap fill on
  // any location field so an existing "from home" plan can be corrected without
  // hunting for a map link. Null unless they've pinned an exact home location.
  const homeCoords =
    me?.home_lat != null && me?.home_lon != null
      ? { lat: me.home_lat, lon: me.home_lon }
      : null;
  // Offline: the dialog still opens so you can read a plan's full details (more
  // than the timeline tile shows), but every control is read-only and Save is
  // disabled — editing needs the server.
  const readOnly = !useOnlineStatus();
  // Ice cream is a casual stop, not a booking: a parlour has no ticket or
  // supplier, and its "confirmation" is really just the name a table was held
  // under — so those fields are dropped/relabelled for it.
  const isIceCream = plan.type === 'ice_cream';

  const [title, setTitle] = useState(plan.title);
  const [confRef, setConfRef] = useState(plan.confirmation_ref);
  const [ticketNumber, setTicketNumber] = useState(plan.ticket_number ?? '');
  const [notes, setNotes] = useState(plan.notes);
  const [cost, setCost] = useState(plan.cost_amount != null ? String(plan.cost_amount) : '');
  const [currency, setCurrency] = useState(plan.cost_currency ?? '');
  const [supplierName, setSupplierName] = useState(plan.supplier_name);
  const [contactEmail, setContactEmail] = useState(plan.contact_email);
  const [contactPhone, setContactPhone] = useState(plan.contact_phone);
  const [website, setWebsite] = useState(plan.website);
  const [links, setLinks] = useState<PlanLinkInput[]>(() => linkRows(plan));
  const [busy, setBusy] = useState(false);

  // The editable parts (dismissed ones are hidden) and their initial snapshot.
  const editableParts = useMemo(() => plan.parts.filter((p) => !p.dismissed_at), [plan.parts]);
  // A multi-leg flight/train/ground booking can have a leg split out into its
  // own plan when it wasn't really part of the same booking (#12).
  const canSplit =
    editableParts.length > 1 &&
    (plan.type === 'flight' || plan.type === 'train' || plan.type === 'ground');
  const [forms, setForms] = useState<Record<number, PartForm>>({});
  const [initial, setInitial] = useState<Record<number, PartForm>>({});

  // Re-sync the form when the dialog (re)opens or switches plans. Not keyed on
  // plan.* fields so an in-flight refetch can't clobber edits.
  useEffect(() => {
    if (!open) return;
    setTitle(plan.title);
    setConfRef(plan.confirmation_ref);
    setTicketNumber(plan.ticket_number ?? '');
    setNotes(plan.notes);
    setCost(plan.cost_amount != null ? String(plan.cost_amount) : '');
    setCurrency(plan.cost_currency ?? '');
    setSupplierName(plan.supplier_name);
    setContactEmail(plan.contact_email);
    setContactPhone(plan.contact_phone);
    setWebsite(plan.website);
    setLinks(linkRows(plan));
    const snap: Record<number, PartForm> = {};
    for (const p of editableParts) snap[p.id] = partForm(p);
    setForms(snap);
    setInitial(snap);
    setCoordsErr({});
    setCoordsBusy({});
    setCoordsPending({});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sync only on (re)open / plan switch
  }, [open, plan.id]);

  const reportError = (err: unknown) => setError(errorMessage(err));

  const patchEnd = (
    partId: number,
    which: 'start' | 'end',
    field: keyof EndForm,
    value: string,
  ) => {
    setForms((prev) => ({
      ...prev,
      [partId]: { ...prev[partId], [which]: { ...prev[partId][which], [field]: value } },
    }));
  };

  // Per-endpoint blur-resolution of a pasted Google Maps URL. A URL that already
  // carries coordinates is decoded client-side; any other Maps URL is followed by
  // the backend. When its destination carries coordinates we pin them directly.
  // When it merely names a place (an iOS "Share" link, which identifies its place
  // by a feature ID Google exposes through no API), the backend geocodes the
  // readable text the link does carry and flags the result for confirmation, so
  // the user sees our best guess and decides. Busy/error/pending are keyed by
  // "partId:which" so each field is independent.
  const [coordsBusy, setCoordsBusy] = useState<Record<string, boolean>>({});
  const [coordsErr, setCoordsErr] = useState<Record<string, string>>({});
  // A geocoded guess awaiting the user's accept/reject, keyed like the two
  // records above. Never written into the field until they confirm it: a
  // geocoded link is a lead, not the pin the user actually chose.
  const [coordsPending, setCoordsPending] = useState<
    Record<string, { lat: number; lon: number; label?: string }>
  >({});
  const coordsKey = (partId: number, which: 'start' | 'end') => `${partId}:${which}`;

  const clearCoordsPending = (key: string) =>
    setCoordsPending((p) => {
      if (!(key in p)) return p;
      const next = { ...p };
      delete next[key];
      return next;
    });

  const resolveCoords = async (partId: number, which: 'start' | 'end') => {
    const key = coordsKey(partId, which);
    // The field only renders once forms[partId] exists, so it's always present
    // by the time a blur fires; read its current value directly.
    const value = forms[partId][which].coords.trim();
    setCoordsErr((p) => ({ ...p, [key]: '' }));
    clearCoordsPending(key);
    // Leave a bare pair or a coords-bearing URL to the synchronous path, and
    // ignore anything that is not a Maps URL at all (handleSave validates it).
    if (value === '' || parseLatLon(value) || !isMapsUrl(value)) return;
    const local = coordsFromText(value);
    if (local) {
      patchEnd(partId, which, 'coords', `${local.lat}, ${local.lon}`);
      return;
    }
    setCoordsBusy((p) => ({ ...p, [key]: true }));
    const r = await resolveCoordsFromInput(value);
    if (r?.needsConfirmation) {
      // A geocoded guess: show it and wait for acceptCoords/rejectCoords.
      setCoordsPending((p) => ({ ...p, [key]: { lat: r.lat, lon: r.lon, label: r.label } }));
    } else if (r) {
      patchEnd(partId, which, 'coords', `${r.lat}, ${r.lon}`);
    } else {
      setCoordsErr((p) => ({ ...p, [key]: MAPS_NO_COORDS }));
    }
    setCoordsBusy((p) => ({ ...p, [key]: false }));
  };

  // Accept pins the geocoded guess exactly like a directly-read coordinate;
  // reject drops it and falls back to the same guidance shown for a link that
  // couldn't be resolved at all, since the user has just told us it was wrong.
  const acceptCoords = (partId: number, which: 'start' | 'end') => {
    const key = coordsKey(partId, which);
    const pending = coordsPending[key];
    if (!pending) return;
    patchEnd(partId, which, 'coords', `${pending.lat}, ${pending.lon}`);
    clearCoordsPending(key);
  };
  const rejectCoords = (partId: number, which: 'start' | 'end') => {
    const key = coordsKey(partId, which);
    clearCoordsPending(key);
    setCoordsErr((p) => ({ ...p, [key]: MAPS_NO_COORDS }));
  };

  const patchFlight = (partId: number, field: keyof FlightForm, value: string) => {
    setForms((prev) => {
      const f = prev[partId].flight;
      if (!f) return prev;
      return { ...prev, [partId]: { ...prev[partId], flight: { ...f, [field]: value } } };
    });
  };

  const patchIceCream = (partId: number, field: keyof IceCreamForm, value: string | number) => {
    setForms((prev) => {
      const f = prev[partId].iceCream;
      if (!f) return prev;
      return { ...prev, [partId]: { ...prev[partId], iceCream: { ...f, [field]: value } } };
    });
  };

  // One updater for the remaining per-type detail sub-forms — each is a flat
  // record of string fields, so a single keyed merge serves all of them.
  type DetailKey =
    | 'hotel'
    | 'train'
    | 'ground'
    | 'dining'
    | 'excursion'
    | 'vehicleHire'
    | 'parking';
  const patchDetail = (partId: number, key: DetailKey, field: string, value: string) => {
    setForms((prev) => {
      const sub = prev[partId][key];
      if (!sub) return prev;
      return {
        ...prev,
        [partId]: { ...prev[partId], [key]: { ...sub, [field]: value } as typeof sub },
      };
    });
  };

  const handleSave = async () => {
    // Reject an unparseable coordinate override before writing anything.
    for (const part of editableParts) {
      const f = forms[part.id];
      for (const end of [f?.start, f?.end]) {
        if (end && end.coords.trim() !== '' && !coordsFromText(end.coords)) {
          setError('Enter coordinates as "lat, lng", or paste a Google Maps link.');
          return;
        }
      }
      if (!f) continue;
      if (
        hasEnd(part) &&
        f.start.date &&
        f.start.time &&
        f.end.date &&
        f.end.time &&
        zonedTimeToUtc(f.end.date, f.end.time, f.end.tz) <
          zonedTimeToUtc(f.start.date, f.start.time, f.start.tz)
      ) {
        setError('A plan can’t end before it starts.');
        return;
      }
    }
    const savedLinks = plan.links ?? [];
    const linkRowsToSave = cleanLinks(links);
    if (linkRowsToSave.some((l) => !isHttpUrl(l.url))) {
      setError('Links need a full web address starting with https:// or http://.');
      return;
    }
    const linksDirty = linksChanged(savedLinks, linkRowsToSave);
    setBusy(true);
    try {
      // The plan-level metadata is sent as one snapshot when any of it changed;
      // the backend COALESCEs each field, so re-sending unchanged values is a
      // no-op. A blank cost parses to undefined and is omitted, which the
      // backend leaves unchanged (cost can be set or corrected but not cleared
      // back to "unknown", mirroring how the part editor treats times).
      const costNum = cost.trim() === '' ? undefined : Number(cost);
      const curr = currency.trim().toUpperCase();
      const costChanged = costNum != null && !Number.isNaN(costNum) && costNum !== plan.cost_amount;
      const metaChanged =
        title.trim() !== plan.title ||
        confRef.trim() !== plan.confirmation_ref ||
        ticketNumber.trim() !== (plan.ticket_number ?? '') ||
        notes !== plan.notes ||
        curr !== (plan.cost_currency ?? '') ||
        supplierName.trim() !== plan.supplier_name ||
        contactEmail.trim() !== plan.contact_email ||
        contactPhone.trim() !== plan.contact_phone ||
        website.trim() !== plan.website ||
        linksDirty ||
        costChanged;
      if (metaChanged) {
        const payload: UpdatePlanInput = {
          title: title.trim(),
          confirmation_ref: confRef.trim(),
          ticket_number: ticketNumber.trim(),
          notes,
          cost_currency: curr,
          supplier_name: supplierName.trim(),
          contact_email: contactEmail.trim(),
          contact_phone: contactPhone.trim(),
          website: website.trim(),
        };
        if (costChanged) payload.cost_amount = costNum;
        // Links replace the set wholesale, so send them only when edited.
        if (linksDirty) payload.links = linkRowsToSave;
        await updatePlan(plan.id, payload);
      }
      const stranded: string[] = [];
      for (const part of editableParts) {
        const patch = buildPatch(part, forms[part.id], initial[part.id]);
        if (!patch) continue;
        const addrChanged = patch.start_address !== undefined || patch.end_address !== undefined;
        const updated = await updatePlanPart(part.id, patch);
        if (addrChanged && isUnlocated(updated)) {
          stranded.push(patch.start_address || patch.end_address || '');
        }
      }
      onClose();
      if (stranded.length > 0) {
        // Surface a single notice even if several parts failed to geocode.
        setNotice({
          severity: 'info',
          message: `Saved — couldn't place "${stranded[0]}" on the map.`,
        });
      }
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleSplit = async (partId: number) => {
    setBusy(true);
    try {
      // The leg moves to a new plan; close so the refreshed timeline shows it.
      await splitPlanPart(partId);
      onClose();
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Edit plan</DialogTitle>
      <DialogContent dividers>
        {readOnly && (
          <Alert severity="info" sx={{ mb: 2 }}>
            You&apos;re offline — viewing only. Reconnect to edit.
          </Alert>
        )}
        {/* A disabled fieldset makes every nested control read-only in one go,
            so an offline transition can't slip an edit through. Reset the
            element's native border/spacing so layout is unchanged. */}
        <Box
          component="fieldset"
          disabled={readOnly}
          sx={{ border: 0, m: 0, p: 0, minInlineSize: 0 }}
        >
          <Stack spacing={2} sx={{ mt: 0.5 }}>
            <TextField
              label="Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              fullWidth
            />
            <TextField
              label={isIceCream ? 'Reservation name' : 'Confirmation ref'}
              value={confRef}
              onChange={(e) => setConfRef(e.target.value)}
              fullWidth
            />
            {!isIceCream && (
              <TextField
                label="Ticket number"
                value={ticketNumber}
                onChange={(e) => setTicketNumber(e.target.value)}
                fullWidth
              />
            )}
            <Stack direction="row" spacing={1}>
              <TextField
                label="Cost"
                type="number"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                slotProps={{ htmlInput: { min: 0, step: '0.01' } }}
                sx={{ flex: 2 }}
              />
              <TextField
                label="Currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                placeholder="GBP"
                slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
                sx={{ flex: 1 }}
              />
            </Stack>
            {!isIceCream && (
              <TextField
                label="Supplier"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                placeholder="Who the booking is with, e.g. British Airways"
                fullWidth
              />
            )}
            <TextField
              label="Contact email"
              type="email"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              fullWidth
            />
            <TextField
              label="Contact phone"
              type="tel"
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              fullWidth
            />
            <TextField
              label="Website"
              type="url"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              placeholder="https://…"
              fullWidth
            />
            <TextField
              label="Notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              fullWidth
              multiline
              minRows={2}
            />

            <PlanLinksEditor links={links} onChange={setLinks} readOnly={readOnly} />

            <PlanAttachments planId={plan.id} attachments={plan.attachments} readOnly={readOnly} />

            {editableParts.map((part, i) => {
              const form = forms[part.id];
              if (!form) return null;
              const withEnd = hasEnd(part);
              return (
                <Box key={part.id}>
                  <Divider sx={{ mb: 1.5 }}>
                    <Typography variant="caption" color="text.secondary">
                      {planTypeLabel(part.type)}
                      {editableParts.length > 1 ? ` ${i + 1}` : ''}
                    </Typography>
                  </Divider>
                  {canSplit && (
                    <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 1 }}>
                      <Button
                        size="small"
                        color="inherit"
                        onClick={() => void handleSplit(part.id)}
                        disabled={busy}
                      >
                        Split out
                      </Button>
                    </Box>
                  )}
                  <EndFields
                    heading={withEnd && isTransferType(part.type) ? 'From' : 'Where'}
                    form={form.start}
                    onChange={(f, v) => patchEnd(part.id, 'start', f, v)}
                    unlocated={startUnlocated(part)}
                    onResolveCoords={() => void resolveCoords(part.id, 'start')}
                    coordsResolving={!!coordsBusy[coordsKey(part.id, 'start')]}
                    coordsError={coordsErr[coordsKey(part.id, 'start')] ?? ''}
                    coordsPending={coordsPending[coordsKey(part.id, 'start')]}
                    onAcceptCoords={() => acceptCoords(part.id, 'start')}
                    onRejectCoords={() => rejectCoords(part.id, 'start')}
                    homeCoords={homeCoords}
                  />
                  {withEnd && (
                    <Box sx={{ mt: 1.5 }}>
                      <EndFields
                        heading={isTransferType(part.type) ? 'To' : 'Until'}
                        form={form.end}
                        onChange={(f, v) => patchEnd(part.id, 'end', f, v)}
                        // Local dates only compare within one timezone (a
                        // flight can land on an earlier local date).
                        minDate={form.end.tz === form.start.tz ? form.start.date : undefined}
                        openOn={form.start}
                        // A non-transfer's "end" is the same place (a hotel's
                        // check-out), so only its time is editable — no second
                        // Place/Address.
                        timeOnly={!isTransferType(part.type)}
                        unlocated={endUnlocated(part)}
                        onResolveCoords={() => void resolveCoords(part.id, 'end')}
                        coordsResolving={!!coordsBusy[coordsKey(part.id, 'end')]}
                        coordsError={coordsErr[coordsKey(part.id, 'end')] ?? ''}
                        coordsPending={coordsPending[coordsKey(part.id, 'end')]}
                        onAcceptCoords={() => acceptCoords(part.id, 'end')}
                        onRejectCoords={() => rejectCoords(part.id, 'end')}
                        homeCoords={homeCoords}
                      />
                    </Box>
                  )}
                  {form.flight && (
                    <Box sx={{ mt: 1.5 }}>
                      <FlightFields
                        form={form.flight}
                        onChange={(f, v) => patchFlight(part.id, f, v)}
                      />
                    </Box>
                  )}
                  {form.iceCream && (
                    <Box sx={{ mt: 1.5 }}>
                      <IceCreamFields
                        form={form.iceCream}
                        onChange={(f, v) => patchIceCream(part.id, f, v)}
                      />
                    </Box>
                  )}
                  {form.hotel && (
                    <Box sx={{ mt: 1.5 }}>
                      <HotelFields
                        form={form.hotel}
                        onChange={(f, v) => patchDetail(part.id, 'hotel', f, v)}
                      />
                    </Box>
                  )}
                  {form.train && (
                    <Box sx={{ mt: 1.5 }}>
                      <TrainFields
                        form={form.train}
                        onChange={(f, v) => patchDetail(part.id, 'train', f, v)}
                      />
                    </Box>
                  )}
                  {form.ground && (
                    <Box sx={{ mt: 1.5 }}>
                      <GroundFields
                        form={form.ground}
                        onChange={(f, v) => patchDetail(part.id, 'ground', f, v)}
                      />
                    </Box>
                  )}
                  {form.dining && (
                    <Box sx={{ mt: 1.5 }}>
                      <DiningFields
                        form={form.dining}
                        onChange={(f, v) => patchDetail(part.id, 'dining', f, v)}
                      />
                    </Box>
                  )}
                  {form.excursion && (
                    <Box sx={{ mt: 1.5 }}>
                      <ExcursionFields
                        form={form.excursion}
                        onChange={(f, v) => patchDetail(part.id, 'excursion', f, v)}
                      />
                    </Box>
                  )}
                  {form.vehicleHire && (
                    <Box sx={{ mt: 1.5 }}>
                      <VehicleHireFields
                        form={form.vehicleHire}
                        onChange={(f, v) => patchDetail(part.id, 'vehicleHire', f, v)}
                      />
                    </Box>
                  )}
                  {form.parking && (
                    <Box sx={{ mt: 1.5 }}>
                      <ParkingFields
                        form={form.parking}
                        onChange={(f, v) => patchDetail(part.id, 'parking', f, v)}
                      />
                    </Box>
                  )}
                </Box>
              );
            })}

          </Stack>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</Button>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={busy || !title.trim() || readOnly}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Flight route/identity inputs. The flight number is always editable —
 * changing it re-resolves the flight server-side, re-deriving route, schedule
 * and tracking. The origin/dest IATA are editable only for an unresolved flight
 * (one the provider can't track); for a resolved flight they're read-only and
 * provider-owned, since editing them would just be overwritten on the next poll. */
function FlightFields({
  form,
  onChange,
}: {
  form: FlightForm;
  onChange: (field: keyof FlightForm, value: string) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Flight
      </Typography>
      <TextField
        label="Flight number"
        size="small"
        value={form.ident}
        onChange={(e) => onChange('ident', e.target.value)}
        helperText="Changing this re-looks-up the flight and its route."
        fullWidth
      />
      <Stack direction="row" spacing={1}>
        <TextField
          label="From (IATA)"
          size="small"
          value={form.originIata}
          onChange={(e) => onChange('originIata', e.target.value)}
          disabled={form.resolved}
          slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
          sx={{ flex: 1 }}
        />
        <TextField
          label="To (IATA)"
          size="small"
          value={form.destIata}
          onChange={(e) => onChange('destIata', e.target.value)}
          disabled={form.resolved}
          slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
          sx={{ flex: 1 }}
        />
      </Stack>
      <Typography variant="caption" color="text.secondary">
        {form.resolved
          ? 'Route is set from live flight data. Change the flight number to re-look it up.'
          : "We couldn't match this flight number, so you can set its route by hand."}
      </Typography>
    </Stack>
  );
}

/** Ice cream inputs: a 0–5 star rating to score the find and a free-text note
 * of what was ordered. Both are saved on the part's ice-cream satellite. */
function IceCreamFields({
  form,
  onChange,
}: {
  form: IceCreamForm;
  onChange: (field: keyof IceCreamForm, value: string | number) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Ice cream
      </Typography>
      <Stack direction="row" spacing={1} alignItems="center">
        <Typography variant="body2" color="text.secondary">
          Rating
        </Typography>
        <Rating
          name="ice-cream-rating"
          value={form.rating}
          onChange={(_, value) => onChange('rating', value ?? 0)}
        />
      </Stack>
      <TextField
        label="What was ordered"
        size="small"
        value={form.whatOrdered}
        onChange={(e) => onChange('whatOrdered', e.target.value)}
        placeholder="e.g. Pistachio &amp; stracciatella cone"
        fullWidth
        multiline
        minRows={2}
      />
    </Stack>
  );
}

/** Accommodation detail inputs: kind, property name, phone, room/pitch and
 * guest count — the fields the map list shows for a stay (PartDetailBlock). */
function HotelFields({
  form,
  onChange,
}: {
  form: HotelForm;
  onChange: (field: keyof HotelForm, value: string) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Accommodation
      </Typography>
      <Autocomplete
        freeSolo
        size="small"
        options={ACCOMMODATION_KINDS}
        value={form.kind}
        inputValue={form.kind}
        onInputChange={(_, v) => onChange('kind', v)}
        onChange={(_, v) => onChange('kind', v ?? '')}
        renderInput={(params) => <TextField {...params} label="Kind" />}
      />
      <Stack direction="row" spacing={1}>
        <TextField
          label="Room / pitch"
          size="small"
          value={form.roomType}
          onChange={(e) => onChange('roomType', e.target.value)}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Guests"
          type="number"
          size="small"
          value={form.guests}
          onChange={(e) => onChange('guests', e.target.value)}
          slotProps={{ htmlInput: { min: 0, step: 1 } }}
          sx={{ flex: 1 }}
        />
      </Stack>
      <TextField
        label="Phone"
        type="tel"
        size="small"
        value={form.phone}
        onChange={(e) => onChange('phone', e.target.value)}
        fullWidth
      />
    </Stack>
  );
}

/** Train detail inputs: operator, service, class and coach/seat/platform. */
function TrainFields({
  form,
  onChange,
}: {
  form: TrainForm;
  onChange: (field: keyof TrainForm, value: string) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Train
      </Typography>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Operator"
          size="small"
          value={form.operator}
          onChange={(e) => onChange('operator', e.target.value)}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Service no."
          size="small"
          value={form.serviceNo}
          onChange={(e) => onChange('serviceNo', e.target.value)}
          sx={{ flex: 1 }}
        />
      </Stack>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Class"
          size="small"
          value={form.cls}
          onChange={(e) => onChange('cls', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          label="Coach"
          size="small"
          value={form.coach}
          onChange={(e) => onChange('coach', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          label="Seat"
          size="small"
          value={form.seat}
          onChange={(e) => onChange('seat', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          label="Platform"
          size="small"
          value={form.platform}
          onChange={(e) => onChange('platform', e.target.value)}
          sx={{ flex: 1 }}
        />
      </Stack>
    </Stack>
  );
}

/** Ground-transport detail inputs: provider, phone, vehicle, driver, pax. */
function GroundFields({
  form,
  onChange,
}: {
  form: GroundForm;
  onChange: (field: keyof GroundForm, value: string) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Ground transport
      </Typography>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Provider"
          size="small"
          value={form.provider}
          onChange={(e) => onChange('provider', e.target.value)}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Phone"
          type="tel"
          size="small"
          value={form.phone}
          onChange={(e) => onChange('phone', e.target.value)}
          sx={{ flex: 1 }}
        />
      </Stack>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Vehicle"
          size="small"
          value={form.vehicle}
          onChange={(e) => onChange('vehicle', e.target.value)}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Driver"
          size="small"
          value={form.driver}
          onChange={(e) => onChange('driver', e.target.value)}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Passengers"
          type="number"
          size="small"
          value={form.pax}
          onChange={(e) => onChange('pax', e.target.value)}
          slotProps={{ htmlInput: { min: 0, step: 1 } }}
          sx={{ flex: 1 }}
        />
      </Stack>
    </Stack>
  );
}

/** Dining detail inputs: reservation name, party size, phone. */
function DiningFields({
  form,
  onChange,
}: {
  form: DiningForm;
  onChange: (field: keyof DiningForm, value: string) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Dining
      </Typography>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Reservation name"
          size="small"
          value={form.reservationName}
          onChange={(e) => onChange('reservationName', e.target.value)}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Party size"
          type="number"
          size="small"
          value={form.partySize}
          onChange={(e) => onChange('partySize', e.target.value)}
          slotProps={{ htmlInput: { min: 0, step: 1 } }}
          sx={{ flex: 1 }}
        />
      </Stack>
      <TextField
        label="Phone"
        type="tel"
        size="small"
        value={form.phone}
        onChange={(e) => onChange('phone', e.target.value)}
        fullWidth
      />
    </Stack>
  );
}

/** Excursion detail inputs: provider and ticket count. */
function ExcursionFields({
  form,
  onChange,
}: {
  form: ExcursionForm;
  onChange: (field: keyof ExcursionForm, value: string) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Excursion
      </Typography>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Provider"
          size="small"
          value={form.provider}
          onChange={(e) => onChange('provider', e.target.value)}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Tickets"
          type="number"
          size="small"
          value={form.ticketCount}
          onChange={(e) => onChange('ticketCount', e.target.value)}
          slotProps={{ htmlInput: { min: 0, step: 1 } }}
          sx={{ flex: 1 }}
        />
      </Stack>
    </Stack>
  );
}

/** Parking detail inputs. Service is a choice of the kinds the email
 * extractor recognises, plus whatever an older or imported booking already
 * holds, so opening the dialog never silently changes it. */
function ParkingFields({
  form,
  onChange,
}: {
  form: ParkingForm;
  onChange: (field: keyof ParkingForm, value: string) => void;
}) {
  const services: string[] = [...PARKING_SERVICES];
  if (form.service && !services.includes(form.service)) services.push(form.service);
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Parking
      </Typography>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Operator"
          size="small"
          value={form.operator}
          onChange={(e) => onChange('operator', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          select
          label="Service"
          size="small"
          value={form.service}
          onChange={(e) => onChange('service', e.target.value)}
          sx={{ flex: 1 }}
        >
          <MenuItem value="">
            <em>Not stated</em>
          </MenuItem>
          {services.map((s) => (
            <MenuItem key={s} value={s}>
              {s}
            </MenuItem>
          ))}
        </TextField>
      </Stack>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Terminal"
          size="small"
          value={form.terminal}
          onChange={(e) => onChange('terminal', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          label="Level, zone or bay"
          size="small"
          value={form.bay}
          onChange={(e) => onChange('bay', e.target.value)}
          sx={{ flex: 1 }}
        />
      </Stack>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Entry code or PIN"
          size="small"
          value={form.entryCode}
          onChange={(e) => onChange('entryCode', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          label="Vehicle registration"
          size="small"
          value={form.registration}
          onChange={(e) => onChange('registration', e.target.value)}
          slotProps={{ htmlInput: { style: { textTransform: 'uppercase' } } }}
          sx={{ flex: 1 }}
        />
      </Stack>
    </Stack>
  );
}

/** Vehicle hire detail inputs: category/vehicle/transmission/fuel policy/
 * mileage plus an excess and a deposit, each with its own currency (not
 * necessarily the plan's booking currency). Leaving an amount blank keeps it
 * unstated rather than sending a zero — see VehicleHireForm's doc comment. */
function VehicleHireFields({
  form,
  onChange,
}: {
  form: VehicleHireForm;
  onChange: (field: keyof VehicleHireForm, value: string) => void;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        Car hire
      </Typography>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Category"
          size="small"
          value={form.category}
          onChange={(e) => onChange('category', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          label="Vehicle"
          size="small"
          value={form.vehicle}
          onChange={(e) => onChange('vehicle', e.target.value)}
          sx={{ flex: 1 }}
        />
      </Stack>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Transmission"
          size="small"
          value={form.transmission}
          onChange={(e) => onChange('transmission', e.target.value)}
          sx={{ flex: 1 }}
        />
        <TextField
          label="Fuel policy"
          size="small"
          value={form.fuelPolicy}
          onChange={(e) => onChange('fuelPolicy', e.target.value)}
          sx={{ flex: 1 }}
        />
      </Stack>
      <TextField
        label="Mileage"
        size="small"
        value={form.mileage}
        onChange={(e) => onChange('mileage', e.target.value)}
        fullWidth
      />
      <Stack direction="row" spacing={1}>
        <TextField
          label="Excess"
          type="number"
          size="small"
          value={form.excessAmount}
          onChange={(e) => onChange('excessAmount', e.target.value)}
          slotProps={{ htmlInput: { min: 0, step: '0.01' } }}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Excess currency"
          size="small"
          value={form.excessCurrency}
          onChange={(e) => onChange('excessCurrency', e.target.value)}
          placeholder="GBP"
          slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
          sx={{ flex: 1 }}
        />
      </Stack>
      <Stack direction="row" spacing={1}>
        <TextField
          label="Deposit"
          type="number"
          size="small"
          value={form.depositAmount}
          onChange={(e) => onChange('depositAmount', e.target.value)}
          slotProps={{ htmlInput: { min: 0, step: '0.01' } }}
          sx={{ flex: 2 }}
        />
        <TextField
          label="Deposit currency"
          size="small"
          value={form.depositCurrency}
          onChange={(e) => onChange('depositCurrency', e.target.value)}
          placeholder="GBP"
          slotProps={{ htmlInput: { maxLength: 3, style: { textTransform: 'uppercase' } } }}
          sx={{ flex: 1 }}
        />
      </Stack>
    </Stack>
  );
}

/** The label / address / date / time / timezone inputs for one endpoint. When
 * timeOnly is set the Place/Address inputs are hidden — used for the "Until"
 * edge of a single-location part (a hotel's check-out shares the check-in
 * place), leaving only its date/time/timezone editable. */
function EndFields({
  heading,
  form,
  onChange,
  timeOnly = false,
  unlocated = false,
  onResolveCoords,
  coordsResolving = false,
  coordsError = '',
  coordsPending,
  onAcceptCoords,
  onRejectCoords,
  homeCoords = null,
  minDate,
  openOn,
}: {
  heading: string;
  form: EndForm;
  onChange: (field: keyof EndForm, value: string) => void;
  /** YYYY-MM-DD: earlier dates can't be picked. */
  minDate?: string;
  /** Another endpoint whose moment the picker opens on while this one is blank. */
  openOn?: EndForm;
  timeOnly?: boolean;
  unlocated?: boolean;
  onResolveCoords?: () => void;
  coordsResolving?: boolean;
  coordsError?: string;
  /** A geocoded guess awaiting accept/reject (see resolveCoords), undefined
   * when there is nothing pending confirmation for this endpoint. */
  coordsPending?: { lat: number; lon: number; label?: string };
  onAcceptCoords?: () => void;
  onRejectCoords?: () => void;
  homeCoords?: { lat: number; lon: number } | null;
}) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        {heading}
      </Typography>
      {!timeOnly && (
        <TextField
          label="Place"
          size="small"
          value={form.label}
          onChange={(e) => onChange('label', e.target.value)}
          fullWidth
        />
      )}
      {!timeOnly && (
        <TextField
          label="Address"
          size="small"
          value={form.address}
          onChange={(e) => onChange('address', e.target.value)}
          helperText="Editing the address re-locates it on the map."
          fullWidth
        />
      )}
      {!timeOnly && unlocated && (
        <Alert severity="warning" sx={{ py: 0 }}>
          This address couldn&apos;t be located on the map. Try a simpler form — e.g. the property
          name and town.
        </Alert>
      )}
      {!timeOnly && (
        <TextField
          label="Coordinates (lat, lng)"
          size="small"
          value={form.coords}
          onChange={(e) => onChange('coords', e.target.value)}
          onBlur={() => onResolveCoords?.()}
          placeholder="optional: e.g. 48.2105, 4.0823 or a Google Maps link"
          error={
            coordsError !== '' ||
            (form.coords.trim() !== '' &&
              parseLatLon(form.coords) === null &&
              !isMapsUrl(form.coords))
          }
          helperText={
            coordsResolving
              ? 'Resolving link…'
              : coordsError !== ''
                ? coordsError
                : form.coords.trim() !== '' &&
                    parseLatLon(form.coords) === null &&
                    !isMapsUrl(form.coords)
                  ? 'Enter as "lat, lng", or paste a Google Maps pin or link.'
                  : 'Paste a Google Maps pin or link to override the geocoded location.'
          }
          fullWidth
        />
      )}
      {!timeOnly && coordsPending && (
        // We geocoded the link's text rather than reading a coordinate from
        // it, so it's a good lead rather than the pin the user chose: it
        // waits here until they say which it is.
        <Alert
          severity="info"
          sx={{ py: 0 }}
          action={
            <Stack direction="row" spacing={1}>
              <Button size="small" onClick={onAcceptCoords} aria-label="Use this location">
                Use it
              </Button>
              <Button size="small" onClick={onRejectCoords} aria-label="Reject this location">
                No
              </Button>
            </Stack>
          }
        >
          We found <strong>{coordsPending.label ?? `${coordsPending.lat}, ${coordsPending.lon}`}</strong>.
          Use this location?
        </Alert>
      )}
      {!timeOnly && homeCoords && (
        <Box sx={{ mt: -0.5 }}>
          <Button
            size="small"
            color="inherit"
            onClick={() => onChange('coords', `${homeCoords.lat}, ${homeCoords.lon}`)}
          >
            🏠 Use my home
          </Button>
        </Box>
      )}
      <Stack direction="row" spacing={1}>
        {/* The same picker the New plan form uses, not the browser's native
            date/time inputs, which follow the OS locale (AM/PM on an en-US
            system). It edits the wall-clock digits only; the zone below says
            where that clock is. Its values are Luxon DateTimes in that zone,
            under Luxon's adapter, because a plain Date can only hold the
            digits in the browser's zone, and a time in that zone's
            spring-forward gap (a New York 01:30 viewed from London on the day
            London's clocks change) would shift by an hour. The date-fns
            adapter can't take a zone. */}
        <LocalizationProvider dateAdapter={AdapterLuxon}>
          <DateTimePicker
            label="Date & time"
            value={zonedDateTime(form.date, form.time, pickerZone(form.tz))}
            timezone={pickerZone(form.tz)}
            onChange={(d) => {
              if (d == null) {
                onChange('date', '');
                onChange('time', '');
              } else if (d.isValid) {
                onChange('date', d.toFormat('yyyy-MM-dd'));
                onChange('time', d.toFormat('HH:mm'));
              }
            }}
            ampm={false}
            referenceDate={
              openOn
                ? (zonedDateTime(openOn.date, openOn.time, pickerZone(openOn.tz))?.setZone(
                    pickerZone(form.tz),
                  ) ?? undefined)
                : undefined
            }
            minDate={
              minDate ? (zonedDateTime(minDate, '00:00', pickerZone(form.tz)) ?? undefined) : undefined
            }
            slotProps={{ textField: { size: 'small' } }}
            sx={{ flex: 1 }}
          />
        </LocalizationProvider>
      </Stack>
      <TimezoneSelect
        value={form.tz}
        onChange={(tz) => onChange('tz', tz)}
        placeholder="Not known"
        helperText="IANA name, e.g. Europe/London. Leave blank if you don't know it."
      />
    </Stack>
  );
}

/** The picker's zone for a form's tz: blank (or, mid-typing, not yet a valid
 * IANA name) is UTC, as it is when the form is saved. */
function pickerZone(tz: string): string {
  return tz && IANAZone.isValidZone(tz) ? tz : 'UTC';
}

/** A form's "YYYY-MM-DD" + "HH:MM" as a picker value in zone, or null when
 * either is blank or malformed. */
function zonedDateTime(date: string, time: string, zone: string): DateTime | null {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if (!year || !month || !day || !time || Number.isNaN(hour) || Number.isNaN(minute)) return null;
  const dt = DateTime.fromObject({ year, month, day, hour, minute }, { zone });
  return dt.isValid ? dt : null;
}
