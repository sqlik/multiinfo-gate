PRAGMA foreign_keys = ON;

-- 1.15: SMS z prefiksem grupy należy do klucza, w ramach którego utworzono grupę. Odbiornik ustala właściciela
-- przy odbiorze. Webhook, integracje, API odbioru i agenci innych kluczy takiego SMS-a nie widzą, a panel widzi
-- wszystko. NULL oznacza SMS bez właściciela, widoczny dla każdego klucza z dostępem do usługi, w tym każdy SMS
-- odebrany przed migracją. Klucze nie są usuwane z bazy, dlatego wartość nie traci odniesienia.
ALTER TABLE inbound_messages ADD COLUMN owner_key_id INTEGER REFERENCES api_keys(id);

-- Grupa, która ustaliła właściciela, wyłącznie do szczegółów odebranej w panelu. Usunięcie grupy zeruje tę
-- kolumnę, a owner_key_id zostaje, dlatego usunięcie grupy nie odsłania SMS-a innym kluczom.
ALTER TABLE inbound_messages ADD COLUMN group_id INTEGER REFERENCES integrations(id) ON DELETE SET NULL;

-- Znacznik duplikatu prefiksu grupy: 1 = inna grupa zachowała ten sam prefiks (po foldText), dlatego ta grupa
-- nie działa. Ustawia go start bramki przy grupach sprzed 1.15, a zdejmuje wyłącznie zapis formularza grupy
-- z prefiksem, który przechodzi sprawdzenie unikalności. Wyłączenie ani usunięcie innej grupy go nie zdejmuje.
ALTER TABLE integrations ADD COLUMN prefix_duplicate INTEGER NOT NULL DEFAULT 0;
