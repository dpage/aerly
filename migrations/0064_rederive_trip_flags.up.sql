-- Migration 0064: re-derive trip flags, and the places at Geneva airport.
--
-- The pass that 0063 started could take a flag from a same-named place in a
-- country the trip never visits, and Geneva airport was looked up as being in
-- France. Clear the one-shot marker again so ReconcileTripPlaces re-derives
-- every flag on the next start, and mark parts at Geneva airport unresolved so
-- the background sweep looks up their city and country again.
UPDATE trips SET place_reconciled = FALSE;

UPDATE plan_parts SET places_resolved = FALSE
WHERE (abs(start_lat - 46.2381) < 0.0005 AND abs(start_lon - 6.1090) < 0.0005)
   OR (abs(end_lat - 46.2381) < 0.0005 AND abs(end_lon - 6.1090) < 0.0005);
