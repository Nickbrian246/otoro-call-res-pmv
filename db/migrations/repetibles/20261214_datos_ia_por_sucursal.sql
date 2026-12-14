-- =====================================================================
-- Lo propio de cada restaurante sale del prompt y se guarda en su sucursal (se edita en Staff Manager):
--   locations.name_hints   : cómo nombran los clientes los platillos (alias, atajos), texto en inglés.
--   locations.speech_terms : palabras difíciles para el reconocimiento de voz (Deepgram keyterms).
--   locations.pickup_wait  : tiempo para recoger que dice la IA; NULL = el de CALL_PICKUP_WAIT (como antes).
-- Repetible: la corre el deploy. Solo llena Hoover y Leeds con lo que antes estaba fijo en el código, y solo si
-- todavía están vacíos (no pisa cambios hechos después en Staff Manager).
-- =====================================================================
BEGIN;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS name_hints text;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS speech_terms text[];
ALTER TABLE locations ADD COLUMN IF NOT EXISTS pickup_wait varchar(60);

-- Texto idéntico a las dos reglas que estaban fijas en src/ai/prompt.ts (sección "Unclear audio").
UPDATE locations
   SET name_hints = $hints$- Section words: "dinner" is a Dinner, "combo" a Combo, "bowl" a Bowl, "bento" a Bento: never switch to another section because of a shared protein (except the names in the next rule).
- Names for a one-protein Special: "hibachi <protein>", "hibachi <protein> plate", "<protein> plate", "<protein> fried rice" or "<protein> rice" (like "hibachi chicken" or "chicken fried rice") mean that protein's Special: record it without asking. Two proteins with "plate" or with no section word ("chicken and shrimp", "chicken and shrimp plate") mean that Combo: record it without asking, unless they said another section ("dinner", "bowl"...). One protein with "combo" ("chicken combo"): ask once if they want the Combo or the Special, saying the Combo has two proteins and the Special has one (with each price); if the Combo, ask for the second protein. Just "fried rice" alone is the side. Just "a hibachi plate" or "a special" with no protein: say yes and ask which protein. In the read-back, say its full name so they hear it's the Special or the Combo; if they say they wanted a bowl, a dinner or another section, fix that line right away.$hints$
 WHERE name_hints IS NULL AND (name ILIKE '%hoover%' OR name ILIKE '%leeds%');

-- Lista idéntica a MENU_KEYTERMS, que estaba fija en src/ai/ai.service.ts.
UPDATE locations
   SET speech_terms = ARRAY[
     'Crab Rangoon','Gyoza','Edamame','Calamari','Shrimp Tempura','Soft Shell Crab','Fire Cracker Shrimp',
     'Teriyaki','Sriracha','Sweet Chili','Hibachi','Bento','Filet Mignon','Mahi Mahi','Scallops','Sesame',
     'yum yum','medium rare','medium well','well done','combo','dinner','noodles','fried rice','steamed rice'
   ]
 WHERE speech_terms IS NULL AND (name ILIKE '%hoover%' OR name ILIKE '%leeds%');
COMMIT;
