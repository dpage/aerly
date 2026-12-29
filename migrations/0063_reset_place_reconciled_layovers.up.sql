-- Migration 0063: re-run the place reconciliation against every trip (issue #202).
--
-- The flag derivation let a country the trip only changed planes in win over a
-- destination in the home country, so a trip to Edinburgh by way of Germany
-- could fly the German flag. It now needs a stay of a day or more, and
-- otherwise goes by the stated destination. The flag is only derived while
-- blank, so clear the one-shot marker, as 0038 did, to have ReconcileTripPlaces
-- re-derive every trip's flag on the next start.
UPDATE trips SET place_reconciled = FALSE;
