# Rozwiązywanie problemów

Ten dokument opisuje typowe problemy z bramką. Punkty są ułożone według tego, co widać na ekranie.
Każdy punkt podaje objaw, sposób sprawdzenia i naprawę.

Polecenia podano dla obu sposobów instalacji. Polecenia dla Dockera wykonujesz na serwerze,
w katalogu `~/multiinfo-gate/docker`. Polecenia dla kontenera LXC wykonujesz w powłoce kontenera.
Sesję w kontenerze otwiera polecenie `pct enter <NUMER-KONTENERA>` w powłoce hosta Proxmox.

## Panel się nie otwiera {#panel-nie-odpowiada}

Objaw: przeglądarka nie może połączyć się z panelem albo odwrotne proxy zwraca błąd 502.

Sprawdź najpierw drogę do panelu. W Dockerze panel nasłuchuje wyłącznie na adresie lokalnym
serwera, więc bez tunelu SSH adres `http://127.0.0.1:8081` nie prowadzi do panelu. Sposób
zestawienia tunelu opisuje rozdział 4.1 [Uruchomienia](uruchomienie.md). W kontenerze LXC panel
nasłuchuje na adresie kontenera. Dostęp do niego opisuje punkt 9.2 [Uruchomienia](uruchomienie.md).

Następnie sprawdź, czy bramka działa.

Docker:

```bash
docker compose ps
```

Oczekiwany wynik: wiersz `multiinfo-gate` ze stanem `Up`. Stan `Restarting` albo brak wiersza
oznacza, że proces nie działa.

Kontener LXC:

```bash
systemctl status multiinfo-gate
```

Oczekiwany wynik: `active (running)`.

Gdy bramka nie działa, przyczynę pokazuje dziennik:

```bash
docker compose logs --tail 50
journalctl -u multiinfo-gate -n 50 --no-pager
```

Pierwsze polecenie dotyczy Dockera, drugie kontenera LXC. Wpis `address already in use` opisuje
punkt [Zajęty port](#zajety-port). Wpis `bramka.awaria_startu` oznacza, że bramka działa w trybie
awaryjnym. Panel pokazuje wtedy stronę z przyczyną, opisaną w punkcie
[Bramka nie rozpoczęła pracy](#awaria-startu).

## Zajęty port {#zajety-port}

Objaw w Dockerze: `docker compose up -d` kończy się komunikatem `port is already allocated` albo
`address already in use`, a kontener nie startuje. Dziennik bramki jest wtedy pusty. Objaw
w kontenerze LXC: usługa nie startuje, a dziennik zawiera `EADDRINUSE`.

Port 8080 albo 8081 zajmuje inny program. Program, który zajmuje port, wskazuje polecenie:

```bash
sudo ss -ltnp | grep -E ':8080|:8081|:8082'
```

W kontenerze LXC pracujesz jako `root`, więc wpisz polecenie bez `sudo`.

Zatrzymaj ten program albo zmień port bramki zmienną `MIG_API_PORT` albo `MIG_ADMIN_PORT`
(rozdział 7.7 [Uruchomienia](uruchomienie.md)). Zajęty port to jedyna awaria startu, przy której
bramka nie pokazuje strony z przyczyną, bo strony nie ma na czym podać.

Zajęty port serwera krótkich linków, domyślnie 8082, nie zatrzymuje bramki. Opis znajdziesz
w punkcie [Serwer krótkich linków nie działa](#serwer-krotkich-linkow). Wyjątkiem jest Docker
z plikiem `docker-compose.nginx.yml`, który publikuje port 8082 na serwerze. Zajęty port zatrzymuje
wtedy start kontenera komunikatem `port is already allocated`. Inny port ustawia zmienna
`MIG_PORT_LINKOW` w `docker/.env`, opisana w rozdziale 6.6 [Uruchomienia](uruchomienie.md).

## Nie znam loginu i hasła do panelu {#pierwsze-konto}

Objaw: ekran logowania odrzuca dane, na przykład `admin` i `admin`.

Bramka nie ma konta domyślnego. Pierwsze konto zakłada się poleceniem na serwerze. Dopóki w bazie
nie ma żadnego konta, ekran logowania pokazuje to polecenie.

![Ekran logowania bez kont: informacja o braku konta domyślnego i polecenie zakładające pierwsze konto](obrazki/logowanie-pierwsze-konto.png)

Docker:

```bash
docker compose exec multiinfo-gate npm run admin:dodaj -- janek
```

`janek` to login. Podaj własny. Polecenie zapyta o hasło. Szczegóły opisuje rozdział 3.4
[Uruchomienia](uruchomienie.md).

Kontener LXC: instalator zakłada pierwsze konto sam i zapisuje dane logowania w pliku:

```bash
cat /root/multiinfo-gate.creds
```

Gdy baza została założona od nowa, dane z pliku są nieaktualne. Nowe konto zakłada wtedy
polecenie:

```bash
runuser -u multiinfo-gate -- sh -c 'set -a; . /etc/multiinfo-gate/env; set +a; exec /usr/bin/node /opt/multiinfo-gate/dist/cli/admin.js "$1"' sh janek
```

Tym samym poleceniem zakładasz konto, gdy jedyny administrator stracił telefon i kody zapasowe.
Stare konto usuwasz potem w panelu, na ekranie **Użytkownicy**.

## Po zalogowaniu wraca ekran logowania {#logowanie-wraca}

Objaw: po haśle i kodzie panel znów pokazuje ekran logowania. Albo ekran logowania pokazuje
komunikat o pracy bez HTTPS.

Ciasteczko sesji panelu wymaga HTTPS albo adresu lokalnego. Otwórz panel przez tunel SSH pod
adresem `http://127.0.0.1:8081` (rozdział 4.1 [Uruchomienia](uruchomienie.md)) albo przez HTTPS
za odwrotnym proxy. Przeglądarka Safari nie zapisuje tego ciasteczka pod adresem
`http://127.0.0.1`. Przez tunel używaj przeglądarki Chrome, Edge albo Firefox.

## Kod z aplikacji jest odrzucany {#kod-odrzucony}

Objaw: komunikat `Kod jest nieprawidłowy` mimo przepisania kodu z aplikacji.

Kod zależy od czasu. Najczęstszą przyczyną jest różnica zegarów telefonu i serwera. Na telefonie
włącz automatyczne ustawianie czasu. Na serwerze sprawdź synchronizację:

```bash
timedatectl
```

Oczekiwany wynik: wiersz `System clock synchronized: yes`.

Zamiast kodu z aplikacji możesz wpisać kod zapasowy, w to samo pole. Pięć błędnych kodów z rzędu
wymaga ponownego podania hasła. Dziesięć nieudanych prób z jednego adresu blokuje go na 15 minut.
Gdy nie ma ani telefonu, ani kodów zapasowych, załóż nowe konto według punktu
[Nie znam loginu i hasła do panelu](#pierwsze-konto).

## Strona „Błąd wewnętrzny bramki” {#blad-wewnetrzny}

Objaw: zamiast ekranu panelu strona `Błąd wewnętrzny bramki` z identyfikatorem zdarzenia.

![Strona błędu wewnętrznego: identyfikator zdarzenia i polecenie, które odnajduje wpis w dzienniku](obrazki/problemy-blad.png)

Bramka zapisała przyczynę w dzienniku jako zdarzenie `panel.wyjatek` z tym identyfikatorem. Wpis
odnajduje polecenie podane na stronie, na przykład dla identyfikatora `3f9a1c07`:

```bash
docker compose logs multiinfo-gate | grep 3f9a1c07
journalctl -u multiinfo-gate | grep 3f9a1c07
```

Pierwsze polecenie dotyczy Dockera, drugie kontenera LXC. Pole `error` wpisu podaje przyczynę.
Najczęstsze przyczyny:

- `database or disk is full` - brak miejsca na dysku, punkt [Brak miejsca na dysku](#brak-miejsca)
- `Nie udało się odszyfrować sekretu` - część danych w bazie zaszyfrowano innym kluczem głównym, punkt
  [Część danych zaszyfrowana innym kluczem](#klucz-czesciowy)

Inną przyczynę zgłoś według punktu [Jak zgłosić problem](#zgloszenie). Dołącz identyfikator
i wpis z dziennika.

## Część danych zaszyfrowana innym kluczem {#klucz-czesciowy}

Objaw: bramka pracuje, ale niektóre ekrany panelu kończą się stroną `Błąd wewnętrzny bramki`.
Dziennik zawiera wpis `klucz.czesc_nieczytelna` albo `panel.wyjatek` z komunikatem
`Nie udało się odszyfrować sekretu`.

Część sekretów w bazie zaszyfrowano innym kluczem głównym niż bieżący. Pozostała część odczytuje
się poprawnie. Tak się dzieje, gdy po zmianie klucza do bazy wpisano nowe dane, na przykład
założono nowe konto panelu. Pole `groups` wpisu `klucz.czesc_nieczytelna` wymienia rodzaje
nieczytelnych danych.

Nie przywracaj poprzedniego klucza. Dane wpisane po zmianie klucza stałyby się wtedy nieczytelne.
Wpisz ponownie dane z wymienionych grup:

| Grupa | Co zrobić |
|---|---|
| `konta_panelu` | załóż nowe konto panelu według punktu [Nie znam loginu i hasła do panelu](#pierwsze-konto), a stare usuń na ekranie **Użytkownicy** |
| `konta_multiinfo` | na karcie konta Multiinfo wpisz ponownie hasło konta i wgraj ponownie plik `.pfx` w sekcji **Wymiana certyfikatu** |
| `klucze_api` | w edycji klucza na ekranie **Klucze API** ustaw ponownie sekret webhooka i przekaż go aplikacji |
| `integracje` | wpisz ponownie hasła i sekrety w formularzu integracji |
| `smtp` | wpisz ponownie hasło serwera SMTP na ekranie **Powiadomienia** |

## Bramka nie rozpoczęła pracy {#awaria-startu}

Objaw: panel zamiast ekranu logowania pokazuje stronę `Bramka nie rozpoczęła pracy` z przyczyną.

![Strona trybu awaryjnego: klucz główny nie pasuje do bazy, co zrobić, identyfikator zdarzenia](obrazki/problemy-klucz.png)

Bramka, która nie może rozpocząć pracy, przechodzi w tryb awaryjny. Nie wysyła ani nie odbiera
wiadomości. Każde wywołanie API dostaje odpowiedź 503 z błędem `unavailable`. Panel na każdym
adresie pokazuje stronę z przyczyną. W dzienniku zostaje wpis `bramka.awaria_startu` z polem
`reason`.

Kontener Dockera w trybie awaryjnym ma stan `unhealthy` w wyniku `docker compose ps`. W wariancie
z Traefikiem (rozdział 6.7 [Uruchomienia](uruchomienie.md)) Traefik pomija taki kontener.
Aplikacje dostają wtedy od Traefika odpowiedź 404 zamiast 503 bramki. Panel przez tunel SSH nadal
pokazuje stronę z przyczyną.

Bramka nie wychodzi z trybu awaryjnego sama. Po usunięciu przyczyny uruchom ją ponownie:

```bash
docker compose up -d --force-recreate
systemctl restart multiinfo-gate
```

Pierwsze polecenie dotyczy Dockera, drugie kontenera LXC. W Dockerze nie wystarcza
`docker compose restart`, ponieważ ponowne uruchomienie zachowuje wartości z pliku `.env` z chwili
utworzenia kontenera. Poprawka w `.env` działa dopiero w nowo utworzonym kontenerze.

Przyczyny opisują punkty niżej. Przyczynę, której strona nie rozpoznała, zgłoś według punktu
[Jak zgłosić problem](#zgloszenie). Dołącz identyfikator ze strony.

### Klucz główny nie pasuje do bazy {#klucz-glowny}

Bramka szyfruje hasła, certyfikaty i sekrety kluczem głównym. Klucz leży w pliku
`~/multiinfo-gate/docker/.env` (Docker) albo `/etc/multiinfo-gate/env` (kontener LXC). Żadnego
z zapisanych sekretów nie można odszyfrować bieżącym kluczem.

Najczęstszą przyczyną jest nadpisanie pliku `.env` nowym kluczem. Dzieje się tak po ponownym
wykonaniu polecenia z rozdziału 3.2 [Uruchomienia](uruchomienie.md). Datę ostatniej zmiany pliku
pokazuje polecenie:

```bash
ls -l --time-style=full-iso .env
```

Wpisz w pliku poprzedni klucz, na przykład z menedżera haseł. Edytor otwiera polecenie
`nano .env`. Wiersz ma postać `MIG_MASTER_KEY=` i 44 znaki. Następnie uruchom bramkę ponownie
według punktu wyżej.

Kopie bazy są zaszyfrowane tym samym kluczem, więc bez niego są równie nieczytelne. Jeżeli poprzedniego
klucza nie ma, bazę trzeba założyć od nowa. Obecną bazę odłóż do katalogu `stara-baza`. Polecenia
niczego nie kasują.

Docker:

```bash
docker compose stop
W=$(docker volume inspect docker_gate-data --format '{{.Mountpoint}}')
sudo sh -c "mkdir -p $W/stara-baza && mv $W/multiinfo-gate.sqlite* $W/stara-baza/"
docker compose up -d
docker compose exec multiinfo-gate npm run admin:dodaj -- janek
```

Kontener LXC:

```bash
systemctl stop multiinfo-gate
mkdir -p /var/lib/multiinfo-gate/stara-baza
mv /var/lib/multiinfo-gate/multiinfo-gate.sqlite* /var/lib/multiinfo-gate/stara-baza/
systemctl start multiinfo-gate
```

W kontenerze LXC nowe konto zakłada polecenie z punktu
[Nie znam loginu i hasła do panelu](#pierwsze-konto). Po zalogowaniu wpisz ponownie konta Multiinfo,
klucze API i integracje. Nowe klucze API przekaż aplikacjom, bo poprzednie przestały działać.
Bieżący klucz z pliku `.env` zapisz w menedżerze haseł.

### Klucz główny w złej postaci {#klucz-nieprawidlowy}

Wartość `MIG_MASTER_KEY` musi zapisywać 32 bajty w kodzie base64, czyli 44 znaki zakończone
znakiem `=`. Bieżąca wartość jest pusta albo obcięta. Zdarza się to najczęściej przy niepełnym
skopiowaniu klucza z menedżera haseł. Wartość pokazuje polecenie `cat .env` w Dockerze albo
`cat /etc/multiinfo-gate/env` w kontenerze LXC.

Wpisz pełny klucz i uruchom bramkę ponownie według punktu wyżej.

### Nie udało się zapisać kopii przed aktualizacją {#kopia-przed-aktualizacja}

Nowe wydanie zmienia schemat bazy. Przed zmianą bramka zapisuje kopię bazy w katalogu `backups`.
Zapis się nie powiódł, dlatego schemat pozostał bez zmian. Najczęstszą przyczyną jest brak
miejsca na dysku. Sprawdzenie i naprawę opisuje punkt [Brak miejsca na dysku](#brak-miejsca).
Po zwolnieniu miejsca uruchom bramkę ponownie.

### Baza z nowszego wydania {#baza-z-nowszego-wydania}

Schemat bazy zmieniło wydanie nowsze niż uruchomione. Dzieje się tak po powrocie do poprzedniej
wersji bez przywrócenia kopii. Bramka nie zmienia takiej bazy.

Uruchom ponownie nowsze wydanie. Albo przywróć kopię `przed-aktualizacja-<WERSJA>.sqlite`
z katalogu `backups` przy zatrzymanej bramce, według punktu 7.4 (Docker) albo 9.4 (kontener LXC)
[Uruchomienia](uruchomienie.md).

### Brak miejsca na dysku {#brak-miejsca}

Wolne miejsce pokazuje polecenie:

```bash
df -h
```

Kolumna `Use%` (albo `Uż%`) przy `/` bliska 100% oznacza brak miejsca. W Dockerze każda aktualizacja
zostawia obraz poprzedniej wersji. Nieużywane obrazy usuwa polecenie:

```bash
docker image prune
```

Polecenie prosi o potwierdzenie. Wpisz `y`. Zajęte miejsce według rodzaju danych pokazuje
`docker system df`.

Bramka sama usuwa kopie nocne starsze niż `MIG_BACKUP_RETENTION_DAYS` dni i zostawia trzy
najnowsze kopie przed aktualizacją. Po zwolnieniu miejsca uruchom bramkę ponownie.

### Brak uprawnień do bazy {#uprawnienia}

Proces bramki nie ma prawa zapisu do pliku bazy albo do katalogu danych. Najczęstszą przyczyną
jest plik przywrócony z kopii z konta `root` bez zmiany właściciela. Właściciela przywraca
polecenie:

```bash
docker compose run --rm --user root multiinfo-gate chown -R node:node /data
chown -R multiinfo-gate:multiinfo-gate /var/lib/multiinfo-gate
```

Pierwsze polecenie dotyczy Dockera, drugie kontenera LXC. Następnie uruchom bramkę ponownie.

### Nieczytelny plik bazy {#uszkodzona-baza}

Plik bazy jest uszkodzony albo nie jest bazą danych bramki. Przywróć najnowszą kopię z katalogu
`backups` według punktu 7.2 (Docker) albo 9.4 (kontener LXC) [Uruchomienia](uruchomienie.md).

### Nieudana aktualizacja schematu {#nieudana-migracja}

Nowe wydanie zmienia schemat bazy. Zmiana została przerwana i wycofana, dlatego baza pozostała
w poprzedniej postaci. Wróć do poprzedniej wersji według punktu
[Po aktualizacji coś nie działa](#po-aktualizacji). Zgłoś problem według punktu
[Jak zgłosić problem](#zgloszenie) i dołącz identyfikator ze strony.

## Po aktualizacji coś nie działa {#po-aktualizacji}

Przy pierwszym starcie nowej wersji bramka sama zapisuje kopię bazy jako
`backups/przed-aktualizacja-<WERSJA>.sqlite`. `<WERSJA>` to numer wersji sprzed aktualizacji.
Bramka zostawia trzy najnowsze takie kopie.

Powrót do poprzedniej wersji to przywrócenie kopii sprzed aktualizacji i uruchomienie poprzedniego
wydania. Oba kroki wykonujesz przy zatrzymanej bramce. Bramka nie może wystartować w nowej wersji
na przywróconej kopii, bo ponownie zmieniłaby jej schemat. Polecenia w tej kolejności podają punkty
7.4 (Docker) i 9.4 (kontener LXC) [Uruchomienia](uruchomienie.md).

Bez przywrócenia kopii poprzednie wydanie może nie rozpoznać schematu bazy. Panel pokaże wtedy
stronę [Baza z nowszego wydania](#baza-z-nowszego-wydania).

## Integracja w stanie „błąd konfiguracji” {#blad-konfiguracji-integracji}

Objaw: lista integracji pokazuje integrację w stanie „błąd konfiguracji”. Szczegóły
integracji nie zawierają przycisku **Edytuj**, a jej dziennik może zawierać wpisy „błąd” z powodem
„konfiguracja nie przechodzi sprawdzenia”. Gdy reguła powiadomień „Błąd integracji” jest włączona,
administrator otrzymuje też powiadomienie, najwyżej jedno na godzinę dla integracji.

Bramka sprawdza konfigurację każdej integracji przy odczycie z bazy. Konfiguracja, która nie
przechodzi sprawdzenia, powstaje po zmianie bazy poza panelem albo po powrocie z nowszej wersji
bramki, która zapisała ustawienia nieznane wersji bieżącej. Bramka nie uruchamia takiej
integracji, ale pozostałe integracje i odbiór SMS-ów działają bez zmian.

Rozwiązanie: wyłącz albo usuń integrację w jej szczegółach, a następnie utwórz ją ponownie
w panelu. Gdy błąd wystąpił po powrocie z nowszej wersji, możesz zamiast tego przywrócić kopię bazy
sprzed aktualizacji według rozdziału [Po aktualizacji coś nie działa](#po-aktualizacji). Zmiany
zapisane po aktualizacji nie znajdują się w tej kopii.

## Grupa SMS w stanie „błąd konfiguracji” po aktualizacji do 1.15 {#grupa-prefiks}

Objaw: lista integracji pokazuje grupę SMS w stanie „błąd konfiguracji” razem z przyczyną, na
przykład „grupa bez prefiksu”. Grupa nie rozsyła SMS-ów, a przycisk **Włącz** jej nie włącza.
Dziennik włączonej grupy zawiera wpis „błąd” z tą samą przyczyną po każdym starcie bramki, w tym
po aktualizacji. Taki wpis powstaje także wtedy, gdy uprawniony nadawca wyśle SMS, który przed
aktualizacją trafiłby do grupy. Gdy reguła powiadomień „Błąd integracji” jest włączona,
administrator otrzymuje też powiadomienie, najwyżej jedno na godzinę dla grupy.

![Strona grupy w stanie „błąd konfiguracji”: ostrzeżenie z przyczyną „grupa bez prefiksu” i odnośnikiem do dokumentacji, wiersz Prefiks z informacją, że grupa nie działa, oraz wpis „błąd” w dzienniku](obrazki/grupa-blad-prefiksu.png)

Od wersji 1.15 prefiks jest obowiązkowy w każdej grupie i musi być unikalny w bramce. Dzięki temu
SMS z prefiksem pasuje najwyżej do jednej grupy, a SMS od uprawnionego nadawcy tej grupy otrzymuje
wyłącznie jej klucz API. Grupa zapisana przed aktualizacją, która nie spełnia tych zasad, nie działa
do chwili poprawienia prefiksu. Do tej chwili SMS z dotychczasowym prefiksem nie należy do klucza
tej grupy, dlatego mogą go otrzymywać aplikacje innych kluczy tej samej usługi. Pozostałe ustawienia
grupy, w tym listy nadawców i odbiorców, pozostają bez zmian. W tym samym stanie jest kopia grupy
utworzona przyciskiem **Utwórz kopię**, ponieważ kopia nie przejmuje prefiksu.

| Przyczyna | Znaczenie | Rozwiązanie |
|---|---|---|
| grupa bez prefiksu | grupa przyjmowała dotąd każdy SMS od uprawnionego nadawcy albo jest kopią innej grupy | ustawić prefiks w formularzu grupy i przekazać go nadawcom |
| prefiks zawiera dwukropek | dwukropek kończy prefiks w SMS-ie, dlatego nie może być jego częścią | usunąć dwukropek z prefiksu w formularzu grupy |
| prefiks niezgodny z zasadami grupy | prefiks zapisany we wcześniejszej wersji zawiera znak niewidoczny, na przykład ukryty znak w emoji ⚠️ | ustawić w formularzu grupy prefiks bez emoji i znaków niewidocznych |
| prefiks używany przez grupę o podanej nazwie | ten sam prefiks zachowała inna grupa | ustawić w formularzu nowy prefiks albo usunąć grupę |
| prefiks zwolniony przez inną grupę | prefiks zachowała inna grupa, która została potem usunięta albo zmieniła prefiks | zapisać grupę w formularzu z dotychczasowym prefiksem |

Prefiks ze spacją, dłuższy niż 20 znaków albo w trybie „Nadawca z systemu” krótszy niż 5 znaków nie
przechodzi sprawdzenia konfiguracji. Taką grupę opisuje punkt
[Integracja w stanie „błąd konfiguracji”](#blad-konfiguracji-integracji).

Gdy przed aktualizacją kilka grup używało tego samego prefiksu, prefiks zachowuje grupa zdolna do
działania, czyli włączona, której klucz API nie został odwołany i nie wygasł. Wśród grup w tym samym
stanie prefiks zachowuje grupa utworzona wcześniej. Bramka porównuje przy tym prefiksy bez względu
na wielkość liter i polskie znaki, dlatego „Serwis” i „serwis” są tym samym prefiksem.

Aby przywrócić działanie grupy:

1. Otwórz grupę na liście integracji i wybierz **Edytuj**.
2. W sekcji **Prefiks** wpisz słowo bez spacji i bez dwukropka, którego nie używa inna grupa.
3. Wybierz **Zapisz grupę**.
4. Gdy grupa jest wyłączona, wybierz na jej stronie **Włącz**.

Oczekiwany wynik: strona grupy nie pokazuje przyczyny, a lista integracji nie pokazuje już stanu
„błąd konfiguracji”. Licznik błędów z ostatniej doby nadal obejmuje wpisy sprzed poprawy. Nowy prefiks przekaż nadawcom albo ustaw w aplikacji wysyłającej, na przykład
w Twilio.

Jeżeli wynik jest inny: formularz odrzuca zapis i podaje przyczynę. Gdy prefiks jest już używany
przez inną grupę, komunikat podaje jej nazwę, także gdy grupa należy do innego konta. Wybierz
wtedy inne słowo i zapisz grupę ponownie.

## Bramka nie widzi SMS-ów od abonentów {#sms-od-abonentow}

Objaw: SMS wysłany z telefonu na numer usługi nie pojawia się w zakładce **Odebrane**. Dziennik
nie zawiera wpisu `odbior.wiadomosc`.

Najczęstszą przyczyną jest aktywny serwis interaktywny w Multiinfo. Serwis interaktywny
przechwytuje wiadomości od abonentów, zanim trafią do API. Bramka ich wtedy nie otrzymuje.
Sprawdź w panelu Multiinfo, czy dla tej usługi działa serwis interaktywny. Wyłączenie serwisu
przywraca przekazywanie wiadomości do API. Gdy nie masz dostępu do tych ustawień, zwróć się do
administratora Polkomtel.

Wpis `odbior.zatrzymany` w dzienniku oznacza inną przyczynę: Multiinfo odrzuciło zapytanie
o wiadomości. Opis zdarzeń odbioru zawiera rozdział 7.3 [Uruchomienia](uruchomienie.md).

## Rozsyłka zakończona kodem -72 {#rozsylka-bez-potwierdzenia}

Objaw: rozsyłka ma stan `failed`, a pole `providerCode` zawiera wartość -72. Komunikat błędu
informuje, że bramka nie ponawia rozsyłki. Dziennik zawiera wpis `rozsylka.nieudana` z kodem -72.

Bramka przekazała rozsyłkę do Multiinfo, ale nie otrzymała potwierdzenia jej utworzenia. Najczęściej
Multiinfo nie odpowiedziało w wyznaczonym czasie albo bramka zatrzymała się w trakcie oczekiwania.
Limit czasu rośnie z liczbą odbiorców i dla 5000 odbiorców wynosi 3 minuty. Multiinfo mogło mimo to
utworzyć rozsyłkę. API Multiinfo nie pozwala sprawdzić, czy rozsyłka powstała, a utworzonej rozsyłki
nie można anulować. Dlatego bramka nie ponawia jej samoczynnie, ponieważ odbiorcy mogliby otrzymać
SMS-y dwukrotnie.

Przed ponownym zleceniem rozsyłki ustal, czy SMS-y dotarły do odbiorców. Najpewniejszym sposobem
jest numer kontrolny umieszczony w każdej rozsyłce, na przykład numer dyżuru IT. Jeżeli termin
rozsyłki minął, a numer kontrolny nie otrzymał SMS-a, rozsyłkę można zlecić ponownie. W wyjątkowych
przypadkach istnienie rozsyłki może sprawdzić administrator Polkomtel, ale nie jest to standardowa
procedura obsługi klienta Multiinfo.

## Rozsyłka nie została wysłana o czasie {#rozsylka-po-terminie}

Objaw: na ekranie **Rozsyłki** rozsyłka z terminem jest oznaczona stanem „termin minął”, a API zwraca dla
niej stan `overdue`.
Strona główna panelu wyświetla pasek z liczbą rozsyłek, które czekają na decyzję administratora.
Administrator otrzymuje powiadomienie „Rozsyłka po terminie”, a dziennik bramki zawiera wpis
`rozsylka.po_terminie`.

![Przegląd panelu z paskiem: 1 rozsyłka czeka na decyzję administratora, ponieważ bramka nie przekazała jej do Multiinfo w ciągu 60 minut od terminu, oraz odnośnikiem Zobacz rozsyłki](obrazki/przeglad-rozsylka-po-terminie.png)

Od wersji 1.13 bramka przechowuje rozsyłkę z terminem u siebie i przekazuje ją do Multiinfo zwykle
10 minut przed terminem. Gdy przekazanie nie nastąpi w ciągu 60 minut od terminu, bramka nie wysyła
rozsyłki samoczynnie, ponieważ jej treść mogła stracić aktualność. Na przykład przypomnienie o wizycie
technika o 8:00 wysłane o 11:00 wprowadziłoby klientów w błąd. Dlatego o wysłaniu albo anulowaniu
rozsyłki decyduje administrator.

| Przyczyna | Sprawdzenie | Rozwiązanie |
|---|---|---|
| bramka nie działała w okolicy terminu, na przykład z powodu awarii serwera albo przerwanej aktualizacji | dziennik bramki z okresu przed terminem | uruchomić bramkę, a następnie podjąć decyzję w panelu |
| Multiinfo wstrzymało konto, na przykład po odrzuceniu certyfikatu | czerwony pasek na stronie głównej i karta konta | usunąć przyczynę według rozdziału 7.5 [Uruchomienia](uruchomienie.md) |
| konto Multiinfo jest wyłączone w panelu | karta konta na ekranie **Konta Multiinfo** | włączyć konto |
| integracja, która zleciła rozsyłkę, jest wyłączona | wiersz „Źródło” w szczegółach rozsyłki i lista integracji | włączyć integrację |

Krótka przerwa nie wymaga decyzji administratora. Jeżeli przeszkoda ustąpi w ciągu 60 minut od
terminu, bramka przekaże rozsyłkę do Multiinfo do natychmiastowej wysyłki.

Celem procedury jest decyzja o rozsyłce, która czeka po terminie:

1. Kliknij **Zobacz rozsyłki** na pasku strony głównej albo otwórz **Rozsyłki** i wybierz filtr
   **Termin minął**.
2. Otwórz rozsyłkę i sprawdź jej termin, źródło i liczbę odbiorców.
3. Kliknij **Wyślij teraz**, jeżeli treść pozostaje aktualna. W przeciwnym razie kliknij
   **Anuluj rozsyłkę**.
4. Potwierdź decyzję w oknie panelu.

![Szczegóły rozsyłki w stanie termin minął: pasek z wyjaśnieniem i przyciskami Wyślij teraz oraz Anuluj rozsyłkę, parametry z terminem i identyfikatorem w Multiinfo nieutworzonym](obrazki/rozsylka-termin-minal.png)

Oczekiwany wynik: po wybraniu „Wyślij teraz” rozsyłka przechodzi w stan „w kolejce”, a Multiinfo
rozpoczyna wysyłkę zaraz po przekazaniu. Anulowana rozsyłka otrzymuje stan „anulowana”, a aplikacja,
która ją zleciła, otrzymuje powiadomienie `package.completed` ze stanem `cancelled`. Dziennik zdarzeń
panelu odnotowuje decyzję wraz z nazwą administratora.

Jeżeli wynik jest inny:

- **Panel informuje, że bramka anulowała rozsyłkę zamiast ją wysłać.** Klucz API rozsyłki został
  w tym czasie odwołany, utracił ważność albo nie obejmuje już jej usługi lub nadpisu. Komunikat
  podaje przyczynę. Przywróć uprawnienia klucza, a następnie zleć rozsyłkę ponownie
- **Panel prosi o włączenie integracji.** Integracja, która zleciła rozsyłkę, jest nadal wyłączona.
  Włącz ją albo anuluj rozsyłkę
- **Panel prosi o wznowienie albo włączenie konta.** Konto Multiinfo, z którego bramka wysyła
  rozsyłkę, jest wstrzymane albo wyłączone. Wznów albo włącz konto, a następnie ponownie kliknij
  **Wyślij teraz**. Możesz także anulować rozsyłkę
- **Rozsyłka pozostaje w stanie „w kolejce”.** Konto Multiinfo zostało wstrzymane albo wyłączone
  już po decyzji administratora. Bramka przekaże rozsyłkę po wznowieniu konta

## Wersja Node.js bez poprawek bezpieczeństwa {#wersja-node}

Objaw: przegląd panelu pokazuje czerwony pasek z informacją, że Node.js, na którym działa bramka,
nie zawiera poprawek bezpieczeństwa z października 2026. Dziennik przy starcie zawiera wpis
`node.bez_poprawek` z zainstalowaną i wymaganą wersją.

Wydanie bezpieczeństwa Node.js z 21 października 2026 usuwa między innymi lukę CVE-2026-111497
w dekoderze Brotli. Luka pozwala uruchomić obcy kod w programie, który rozpakowuje spreparowane
dane. Według CISA jest ona aktywnie wykorzystywana. Bramka rozpakowuje dane Brotli w odpowiedziach
serwerów, do których wysyła webhooki i zapytania uzupełniające, dlatego luka dotyczy także jej.
Bramka działa na Node.js z linii 22, dlatego wymagana jest wersja 22.23.4 lub nowsza z tej linii.

W Dockerze Node.js jest częścią obrazu bramki. Aktualizacja do najnowszego wydania według
rozdziału [7.4 Uruchomienia](uruchomienie.md#74-aktualizacja) usuwa pasek.

W kontenerze LXC Node.js jest pakietem systemu kontenera. Zaktualizuj go w konsoli kontenera,
a następnie uruchom bramkę ponownie:

```bash
apt update && apt install --only-upgrade nodejs
systemctl restart multiinfo-gate
```

Oczekiwany wynik: polecenie `node -v` zwraca wersję 22.23.4 lub nowszą, a pasek znika
z przeglądu.

## Microsoft 365 {#microsoft-365}

Punkty poniżej dotyczą konta Microsoft 365, skrzynek Mail2SMS w Microsoft 365 i wysyłki maili
przez skrzynkę bramki. Przygotowanie skrzynki bramki opisuje punkt 4.8
[Uruchomienia](uruchomienie.md#48-konto-microsoft-365). Kody błędów AADSTS pochodzą od
Microsoftu. Panel podaje je w szczegółach konta, a Microsoft wyświetla je na stronie logowania.

### Konto Microsoft 365 wymaga logowania {#m365-wymaga-logowania}

Objaw: przegląd panelu wyświetla pasek z informacją, że konto Microsoft 365 wymaga ponownego
logowania. Administrator otrzymuje powiadomienie mailem albo SMS-em, a skrzynki korzystające
z konta nie są sprawdzane.

![Przegląd panelu z paskiem o koncie Microsoft 365 wymagającym ponownego logowania i przyciskiem Zaloguj ponownie](obrazki/przeglad-m365.png)

Microsoft unieważnił logowanie bramki. Najczęstszymi przyczynami są zmiana albo reset hasła skrzynki
bramki oraz odwołanie sesji w Entra ID. Kod błędu w szczegółach konta wskazuje przyczynę:

| Kod | Przyczyna | Rozwiązanie |
|---|---|---|
| AADSTS50173, AADSTS50133 | zmiana hasła konta albo odwołanie sesji | kliknąć „Zaloguj ponownie” i zalogować konto aktualnym hasłem |
| AADSTS700082 | logowanie wygasło po 90 dniach bez użycia | kliknąć „Zaloguj ponownie” |
| AADSTS50076, AADSTS50079 | zasady katalogu wymagają drugiego składnika | kliknąć „Zaloguj ponownie” i potwierdzić logowanie drugim składnikiem |
| AADSTS53003 | zasady dostępu warunkowego blokują logowanie | postąpić według punktu [Dostęp warunkowy blokuje konto](#m365-dostep-warunkowy) |
| AADSTS65001 | cofnięta zgoda na uprawnienia aplikacji | postąpić według punktu [Microsoft prosi o zgodę na uprawnienia](#m365-zgoda) |
| AADSTS7000112 | aplikacja wyłączona w Entra ID | włączyć aplikację we właściwościach w sekcji Aplikacje dla przedsiębiorstw |

Ponowne logowanie rozpoczyna przycisk **Zaloguj ponownie** na pasku przeglądu albo
w szczegółach konta. Zaloguj się adresem skrzynki bramki, a nie własnym kontem administratora.

Oczekiwany wynik: stan konta zmienia się na „Połączone”, pasek znika z przeglądu, a skrzynki
wznawiają pracę przy najbliższym sprawdzeniu.

Wiadomości, które nadeszły w czasie przerwy, bramka przetwarza po ponownym logowaniu. Wiadomości
starsze niż limit ustawiony w integracji pozostają w skrzynce bez wysyłki SMS-a. Opis limitu
znajdziesz w rozdziale 5.1 [Integracji z aplikacjami](integracje.md#51-skrzynka).

### Microsoft odrzuca adres przekierowania {#m365-adres-przekierowania}

Objaw: po kliknięciu **Zapisz i zaloguj w Microsoft** albo **Zaloguj ponownie** strona logowania
Microsoft wyświetla błąd AADSTS50011. Komunikat informuje, że adres przekierowania nie pasuje do
adresów skonfigurowanych dla aplikacji.

Panel tworzy adres przekierowania z adresu, pod którym jest otwarty. Panel otwarty pod inną nazwą
tworzy adres, którego nie ma w rejestracji aplikacji. Na przykład adres `http://localhost:8081`
wymaga osobnego wpisu, nawet gdy rejestracja zawiera już `http://127.0.0.1:8081`. Numer portu przy
adresach `127.0.0.1` i `localhost` nie ma znaczenia, ponieważ Microsoft go nie porównuje. Szczegóły
konta ostrzegają o różnicy adresów jeszcze przed logowaniem. Panel nie otrzymuje samego błędu,
ponieważ Microsoft nie przekierowuje przeglądarki na adres spoza rejestracji.

Aby dopisać adres do rejestracji:

1. W szczegółach konta kliknij **Edytuj** i skopiuj adres przekierowania przyciskiem **Kopiuj**.
2. W centrum administracyjnym Microsoft Entra otwórz rejestrację aplikacji i przejdź do sekcji
   **Authentication (Preview)**.
3. Przy platformie „Aplikacje mobilne i klasyczne” kliknij **Edytuj**, wklej skopiowany adres
   w pustym polu i kliknij **Konfiguruj**.
4. Wróć do szczegółów konta w panelu i kliknij **Zaloguj ponownie**.

Oczekiwany wynik: Microsoft wyświetla stronę wyboru konta, a po logowaniu przeglądarka wraca do
panelu. Zamiast dopisywania kolejnych adresów możesz też otwierać panel zawsze pod tym samym
adresem, na przykład przez tunel z rozdziału 4.1 Uruchomienia.

### Microsoft prosi o zgodę na uprawnienia {#m365-zgoda}

Objaw: przy logowaniu skrzynki bramki strona Microsoft prosi o zgodę na uprawnienia albo wyświetla
błąd AADSTS65001. Ten sam kod może też pojawić się w szczegółach konta po zerwaniu logowania.

Zgoda administratora nie obejmuje wszystkich uprawnień aplikacji albo została cofnięta. Użytkownik
skrzynki bramki bez roli administracyjnej nie udziela zgody samodzielnie, a zasady organizacji zwykle
na to nie pozwalają.

Rozwiązanie: w centrum administracyjnym Microsoft Entra otwórz rejestrację aplikacji i przejdź do
sekcji **Uprawnienia interfejsu API**. Sprawdź, czy lista zawiera sześć uprawnień wymienionych
w punkcie 4.8 Uruchomienia. Kliknij **Wyraź zgodę administratora dla katalogu** i potwierdź,
a następnie kliknij w panelu **Zaloguj ponownie**.

Oczekiwany wynik: przy każdym uprawnieniu widnieje udzielona zgoda dla organizacji, a logowanie
przebiega bez ekranu zgody.

### Dostęp warunkowy blokuje konto {#m365-dostep-warunkowy}

Objaw: logowanie kończy się błędem AADSTS53003 na stronie Microsoft albo w szczegółach konta.

Zasady dostępu warunkowego w Entra ID blokują logowanie skrzynki bramki. Takie zasady
ograniczają na przykład logowanie do urządzeń zarządzanych przez firmę albo do wybranych
lokalizacji. Bramka odnawia logowanie z adresu IP serwera, na którym działa. Dlatego zasada
lokalizacji może ją zablokować także wtedy, gdy logowanie w przeglądarce się powiodło.

Rozwiązanie: poproś administratora Microsoft 365 o wyłączenie skrzynki bramki z zasady, która
blokuje logowanie, albo o dopuszczenie adresu IP serwera bramki. Nazwę zasady przedstawia
dziennik logowania konta w centrum administracyjnym Microsoft Entra. Po zmianie zasady kliknij
w panelu **Zaloguj ponownie**.

### Skrzynka Microsoft 365 odrzuca logowanie {#m365-skrzynka}

Objaw: konto Microsoft 365 jest w stanie „Połączone”, ale skrzynka Mail2SMS zgłasza błąd
logowania. Stan skrzynki zawiera komunikat „Logowanie odrzucone” i odpowiedź serwera Exchange.

Konto działa, ale Exchange odmawia dostępu do skrzynki. Odpowiedź serwera wskazuje przyczynę:

| Odpowiedź serwera | Przyczyna | Rozwiązanie |
|---|---|---|
| `User is authenticated but not connected.` | IMAP wyłączony w skrzynce bramki | zaznaczyć IMAP na karcie Poczta skrzynki bramki i odczekać około 30 minut |
| `User is authenticated but not connected.` | nowe uprawnienie do skrzynki współdzielonej, które zaczyna działać po kilkunastu minutach od nadania | odczekać kilkanaście minut i kliknąć **Sprawdź teraz** w szczegółach integracji |
| `Login failed.` | skrzynka o podanym adresie nie istnieje, na przykład z powodu literówki | poprawić pole Adres skrzynki w integracji |

Przy skrzynce współdzielonej sprawdź także, czy skrzynka bramki posiada do niej uprawnienie
pełnego dostępu. Po usunięciu przyczyny kliknij **Sprawdź teraz** w szczegółach integracji.

Oczekiwany wynik: stan skrzynki przedstawia czas ostatniego sprawdzenia bez błędu.

### Mail testowy kończy się błędem 535 5.7.139 {#m365-smtp}

Objaw: przycisk **Wyślij mail testowy** w wariancie Microsoft 365 kończy się komunikatem
`535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox`
z podpowiedzią panelu.

Opcja „SMTP z uwierzytelnianiem” jest wyłączona w skrzynce bramki. Rozwiązanie:
w centrum administracyjnym Microsoft 365 otwórz użytkownika skrzynki bramki, przejdź na kartę **Poczta**, kliknij
**Zarządzaj aplikacjami poczty e-mail** i zaznacz **SMTP z uwierzytelnianiem**. Zmiana zaczyna
obowiązywać po około 30 minutach, dlatego mail testowy wyślij ponownie po tym czasie.

Oczekiwany wynik: panel potwierdza wysłanie maila testowego. Pozostałe odpowiedzi serwera
Microsoft 365 opisuje rozdział 9.1 [Integracji z aplikacjami](integracje.md#91-smtp).

### Wiadomość pracownika zostaje pominięta {#m365-nadawca}

Objaw: wiadomość wysłana przez pracownika firmy na skrzynkę Microsoft 365 nie powoduje wysłania
SMS-a. Dziennik integracji zawiera wpis „pominięto” z powodem „brak potwierdzenia SPF/DKIM od
serwera”.

Exchange Online nie dopisuje wyniku SPF ani DKIM do poczty wysłanej wewnątrz organizacji, tylko
oznacza ją jako wewnętrzną. Bramka uznaje to oznaczenie wyłącznie dla nadawcy z domeny skrzynki.
Wiadomość od pracownika z innej domeny wymaga więc potwierdzenia SPF albo DKIM, którego poczta
wewnętrzna nie zawiera. Taka sytuacja występuje na przykład przy skrzynce
`alarmy@firma.onmicrosoft.com` i pracownikach z adresami `@firma.pl`.

Rozwiązanie: sprawdź w dzienniku adres nadawcy i porównaj jego domenę z adresem skrzynki. Gdy
domeny się różnią, utwórz skrzynkę bramki z adresem w domenie pracowników, połącz ją na ekranie
**Konta Microsoft 365** i wskaż w integracji. Gdy pracownicy korzystają z kilku domen, wiadomości z pozostałych domen wymagają
wyłączenia przełącznika **Wymagaj potwierdzenia nadawcy przez serwer (SPF/DKIM)**. Lista
nadawców nadal ogranicza wtedy dozwolone adresy, ale osoba znająca adres z listy może go
podrobić.

### Powiadomienia przez Microsoft 365 trafiają do spamu {#m365-spam}

Objaw: mail testowy albo powiadomienie wysłane przez konto Microsoft 365 trafia do folderu spamu
albo dociera z opóźnieniem. Śledzenie wiadomości w centrum administracyjnym Exchange potwierdza
doręczenie.

Problem dotyczy zwykle skrzynki, która przekazuje pocztę dalej, na przykład do prywatnej skrzynki
administratora. Przekazanie łamie sprawdzenie SPF, a bez podpisu DKIM serwer docelowy nie może
potwierdzić nadawcy. Bramka przekazała mail do Microsoft 365 poprawnie, dlatego jej ustawienia
nie wymagają zmian.

Rozwiązanie: włącz w Microsoft 365 podpis DKIM dla domeny skrzynki bramki. Odbiorca, który
przekazuje pocztę dalej, powinien dopisać adres nadawcy bramki do listy bezpiecznych nadawców
w skrzynce docelowej.

## Sprawdzenie domeny skracacza kończy się błędem {#skracacz-sprawdzenie-domeny}

Objaw: po kliknięciu **Sprawdź domenę** w elemencie **Skracacz linków** domena otrzymuje plakietkę
„sprawdzenie nieudane”. Strona domeny podaje krok, na którym sprawdzenie się zatrzymało, oraz kod
błędu.

Sprawdzenie pobiera z bramki jednorazowy token spod adresu
`https://<domena>/.well-known/multiinfo-gate/<token>`. Żądanie przechodzi tę samą drogę co kliknięcie
odbiorcy SMS-a: przez DNS, serwer pośredniczący i certyfikat HTTPS do portu krótkich linków bramki.
Wynik pozytywny potwierdza więc całą drogę za jednym razem.

| Krok | Przyczyna | Rozwiązanie |
|---|---|---|
| rozwiązanie nazwy | brak rekordu DNS domeny albo nowy rekord nie dotarł jeszcze do serwerów DNS | dodać rekord A dla domeny głównej albo rekord CNAME dla subdomeny, a następnie odczekać czas ważności rekordu |
| rozwiązanie nazwy | serwer bramki otrzymuje dla domeny adres w sieci wewnętrznej, na przykład z wewnętrznego serwera DNS | skierować publiczny rekord DNS na publiczny adres serwera, a działanie linku sprawdzić z telefonu w sieci komórkowej albo ustawić `MIG_LINKS_ALLOW_PRIVATE=1` w środowisku bramki |
| połączenie | serwer pośredniczący nie wystawia portu krótkich linków pod tą domeną albo zapora blokuje port 443 | wystawić port krótkich linków na serwerze pośredniczącym i otworzyć port 443 w zaporze |
| połączenie | sieć bez pętli zwrotnej NAT, w której serwer nie może połączyć się z własnym adresem publicznym | otworzyć krótki link z telefonu w sieci komórkowej, a działający link potwierdza gotowość domeny |
| certyfikat | certyfikat wygasł, nie obejmuje domeny albo serwer pośredniczący jeszcze go nie uzyskał | sprawdzić certyfikat na serwerze pośredniczącym i ponowić sprawdzenie po jego wystawieniu |
| odpowiedź | domena prowadzi do innego serwera, do panelu, do API albo do innej instancji bramki | skierować domenę na port krótkich linków tej bramki, domyślnie 8082 |

Domena niesprawdzona albo z nieudanym sprawdzeniem może zostać użyta przy kluczu. Sprawdzenie nie
blokuje pracy, ponieważ w niektórych sieciach wynik negatywny nie oznacza awarii.

Plakietka „sprawdzona z ostrzeżeniem” oznacza, że linki działają, ale kliknięcia przechodzą przez
serwer pośredniczący, któremu bramka nie ufa. Bramka liczy wtedy wszystkie wejścia jako wejścia
z adresu tego serwera, dlatego limit 60 wejść na minutę obejmuje wszystkich odbiorców kampanii razem.
Ustaw zmienną `MIG_TRUSTED_PROXIES` z wartością podaną na stronie domeny, uruchom bramkę ponownie
i sprawdź domenę jeszcze raz. W Dockerze, także za nginx na serwerze, wartością jest zwykle
`172.16.0.0/12`.

## Serwer krótkich linków nie działa {#serwer-krotkich-linkow}

Objaw: przegląd panelu i element **Skracacz linków** wyświetlają pasek „Serwer krótkich linków nie
działa”. Dziennik zawiera wpis `linki.serwer_nie_dziala` z adresem, portem i kodem błędu.

Serwer krótkich linków przyjmuje kliknięcia odbiorców na osobnym porcie, domyślnie 8082. Gdy bramka
nie może uruchomić nasłuchu na tym porcie, pozostałe funkcje działają bez zmian: API, panel, wysyłka
i odbiór. Do czasu usunięcia przyczyny bramka nie skraca linków i wysyła je w pełnej postaci,
a odpowiedź API zawiera wtedy zgłoszenie `domain_unavailable`. Krótkie linki wysłane wcześniej nie
otwierają się, dopóki serwer nie działa.

Najczęstszą przyczyną jest inny program, który zajmuje port 8082. Dziennik podaje wtedy kod
`EADDRINUSE`. Program, który zajmuje port, wskazuje polecenie:

```bash
sudo ss -ltnp | grep ':8082'
```

W kontenerze LXC pracujesz jako `root`, więc wpisz polecenie bez `sudo`.

Zatrzymaj ten program albo zmień port serwera krótkich linków zmienną `MIG_LINKS_PORT`. Opis
zmiennej zawiera rozdział 7.7 [Uruchomienia](uruchomienie.md). Po zmianie portu skieruj na nowy numer
serwer pośredniczący domen skracacza, a następnie uruchom bramkę ponownie. Pasek znika, gdy serwer
krótkich linków zacznie działać.

## Krótki link prowadzi do strony „Link wygasł” {#link-wygasl}

Objaw: odbiorca otwiera krótki link z SMS-a i widzi stronę „Link wygasł” zamiast strony docelowej.

Strona „Link wygasł” zastępuje stronę docelową, gdy link nie może do niej prowadzić. Kod HTTP
strony wskazuje grupę przyczyn. Kod 410 oznacza link znany bramce, ale nieważny, a kod 404 link
nieznany tej domenie. Kod podaje polecenie `curl -I` z krótkim linkiem.

| Przyczyna | Sprawdzenie | Rozwiązanie |
|---|---|---|
| link stracił ważność | panel **Analityka** w szczegółach kampanii podaje ważność linków | wysłać kampanię ponownie z dłuższą ważnością w żądaniu albo przy kluczu |
| linki kampanii zostały wyłączone | szczegóły kampanii pokazują plakietkę „linki wyłączone” z datą | kliknąć **Włącz linki**, gdy wyłączenie nie było zamierzone |
| domena skracacza jest wyłączona | lista w elemencie **Skracacz linków** pokazuje stan „wyłączona” | kliknąć **Włącz domenę** na stronie domeny |
| wiadomość została anulowana | szczegóły wiadomości pokazują stan `cancelled` | wysłać wiadomość ponownie |
| bramka usunęła link 30 dni po jego wygaśnięciu | szczegóły kampanii informują o usunięciu szczegółów odbiorców | wysłać kampanię ponownie |
| link otwarto z błędem w kodzie albo pod inną domeną skracacza tej bramki | adres w przeglądarce różni się od krótkiego linku w SMS-ie | otworzyć link bezpośrednio z SMS-a |
| link pochodzi z odpowiedzi Mail2SMS do nadawcy wiadomości e-mail | krótki link kończy się kodem zastępczym `0000000` | otworzyć link z SMS-a odbiorcy, ponieważ odpowiedź do nadawcy nie zawiera kodów odbiorców |

Opis ważności i przechowywania linków zawiera rozdział 11 artykułu
[Skracacz linków i kampanie](skracacz.md).

## Kampania nie pokazuje otwarć mimo wejść w linki {#linki-bez-otwarc}

Objaw: kafelek „Automaty” w szczegółach kampanii pokazuje wejścia, a kafelki „Otwarcia”
i „Kliknięcia” pokazują 0 albo wartości niższe od oczekiwanych.

Wejście automatu oznacza pobranie linku przez program, a nie przez odbiorcę. Wiadomości Google
pobierają podgląd linku przez serwer Google zaraz po doręczeniu SMS-a. Wiadomości Apple pobierają
podgląd po stuknięciu „Stuknij, aby wczytać podgląd” przy SMS-ie od nieznanego nadawcy.
Komunikatory, skanery poczty i programy zabezpieczające pobierają link w podobny sposób. Bramka nie
wlicza takich wejść do otwarć ani kliknięć, ponieważ nie świadczą o zainteresowaniu odbiorcy. Wiele
automatów przy niewielu otwarciach oznacza więc zwykle, że SMS-y dotarły, ale odbiorcy nie stuknęli
linku.

Bramka rozpoznaje automat po metodzie `HEAD`, po nagłówku wstępnego pobierania i po nazwie
programu w nagłówku `User-Agent`. Automatem jest też wejście bez nagłówka `Accept-Language`,
który wysyła każda przeglądarka. Do automatów należy też sprawdzenie linku z komputera
poleceniem `curl`. Link otwarty w przeglądarce telefonu liczy się jako otwarcie. Wejścia w czasie,
gdy linki kampanii są wyłączone, nie liczą się do żadnej z tych liczb.

Działanie liczników potwierdza krótki link z SMS-a testowego. Otwórz go w przeglądarce telefonu,
a następnie odśwież szczegóły kampanii. Oczekiwany wynik: kafelki „Otwarcia” i „Kliknięcia”
rosną o 1.

## Link w SMS-ie nie został skrócony {#link-niezamieniony}

Objaw: SMS dotarł z pełnym adresem zamiast krótkiego linku, a kampania nie pojawia się w elemencie
**Kampanie**.

Odpowiedź API na wysyłkę zawiera blok `links`, gdy bramka skróciła albo pominęła link oraz gdy
ustawienie klucza zmieniło wybór wysyłającego. Pole `notice` i lista `skipped` w tym bloku
wskazują przyczynę. Opis bloku znajdziesz w rozdziale 3 [API dla aplikacji](api.md).

| Przyczyna | Sprawdzenie | Rozwiązanie |
|---|---|---|
| klucz ma tryb skracania „Wyłączone” | sekcja **Skracanie linków** w formularzu klucza, a w odpowiedzi API `notice` równe `disabled_by_key` | wybrać tryb „Decyduje wysyłający” albo „Zawsze” |
| żądanie zawiera `shortenLinks: false` przy trybie „Decyduje wysyłający” | body żądania albo pole „Skracanie linków” w akcji Power Automate | usunąć pole albo ustawić wartość `true` |
| domena linku nie należy do dozwolonych domen docelowych klucza | odpowiedź API wymienia link w `skipped` z powodem `domain_not_allowed` | dopisać domenę w polu **Dozwolone domeny docelowe** klucza |
| adres jest dłuższy niż 2048 znaków | odpowiedź API wymienia link w `skipped` z powodem `too_long` | usunąć z adresu zbędne parametry |
| treść zawiera więcej niż 10 linków | odpowiedź API wymienia kolejne linki w `skipped` z powodem `too_many` | ograniczyć liczbę linków albo podzielić treść na kilka SMS-ów |
| link jest krótkim linkiem tej bramki | adres w treści zaczyna się od domeny skracacza | wpisać w treści adres docelowy zamiast krótkiego linku |
| link nie zaczyna się od `https://` ani `http://` | treść zawiera adres w postaci `www.firma.pl/oferta` | wpisać link w treści z `https://` |
| domena skracacza jest wyłączona albo serwer krótkich linków nie działa | odpowiedź API zawiera `notice` równe `domain_unavailable`, a panel wyświetla pasek „Serwer krótkich linków nie działa” | włączyć domenę albo usunąć przyczynę według punktu [Serwer krótkich linków nie działa](#serwer-krotkich-linkow) |
| SMS wysłano innym kluczem | szczegóły wiadomości na ekranie **Wiadomości** podają nazwę klucza | wysłać kampanię kluczem z włączonym skracaniem |

SMS-y powiadomień bramki dla administratorów nie są skracane nigdy, niezależnie od ustawień klucza.

## Agenci AI {#agenci-ai}

Punkty poniżej dotyczą aplikacji AI połączonych z bramką przez serwer MCP. Integrację „Agent AI”,
połączenia pracowników i konfigurację w poszczególnych aplikacjach opisuje artykuł
[Agenci AI](agenci-ai.md).

### Kod połączenia nie działa {#agent-kod}

Objaw: strona połączenia bramki wyświetla komunikat „Kod jest nieprawidłowy albo nieaktualny.
Poproś administratora bramki o nowy kod.”

Bramka podaje ten sam komunikat przy każdej przyczynie, ponieważ osobne komunikaty ułatwiałyby
odgadywanie kodów. Przyczynę wskazuje stan połączenia w sekcji **Połączenia** szczegółów integracji:

| Stan połączenia | Przyczyna | Rozwiązanie |
|---|---|---|
| czeka na kod | kod został wpisany z błędem albo pochodzi z innego połączenia | wpisać kod ponownie z tekstu do przekazania |
| aktywne | kod został już użyty, na przykład w innej aplikacji albo przy wcześniejszej próbie | wygenerować nowy kod przyciskiem **Nowy kod** |
| kod wygasł | kod nie został użyty przed terminem ważności | wygenerować nowy kod przyciskiem **Nowy kod** |
| wygasłe albo odwołane | połączenie przestało działać i nie przyjmuje kodów | dodać nowe połączenie |

Wielkość liter, spacje i myślniki w kodzie nie mają znaczenia. Bramka traktuje także literę O jak cyfrę 0
oraz litery I i L jak cyfrę 1, dlatego pomyłka między tymi znakami nie powoduje odrzucenia kodu.

Strona połączenia może wyświetlić także inne komunikaty:

- **„Bramka wstrzymała sprawdzanie kodów po zbyt wielu nieudanych próbach”.** Z jednego adresu wpisano
  10 błędnych kodów w ciągu 15 minut albo ze wszystkich adresów łącznie 100 błędnych kodów. Bramka
  wznawia sprawdzanie po 15 minutach
- **„Żądanie połączenia wygasło”.** Od otwarcia strony połączenia minęło ponad 15 minut. Wróć do
  aplikacji i rozpocznij łączenie ponownie
- **„Adres powrotu nie zgadza się z adresem zarejestrowanym przez aplikację”.** Aplikacja zarejestrowała
  się w bramce ponownie z innym adresem. Usuń łącznik w aplikacji i dodaj go ponownie

### Aplikacja nie widzi narzędzi bramki {#agent-narzedzia}

Objaw: łącznik jest połączony, ale agent odpowiada, że nie posiada narzędzia do wysyłki albo odczytu.
Agent może też korzystać wyłącznie z narzędzia „Co mogę?”.

Zapytaj agenta „Co mogę zrobić przez bramkę?”. Widok „Co mogę?” wymienia uprawnienia połączenia.

| Przyczyna | Sprawdzenie | Rozwiązanie |
|---|---|---|
| integracja nie obejmuje zakresu potrzebnego do czynności | sekcja **Uprawnienia** w widoku „Co mogę?” albo sekcja **Zakresy** w formularzu integracji | dodać zakres w integracji albo połączyć pracownika z inną integracją |
| ChatGPT pamięta listę narzędzi z chwili dodania wtyczki | narzędzia brakuje po aktualizacji bramki, zmianie zakresów albo połączeniu z inną integracją | kliknąć **Odśwież narzędzia** w ustawieniach wtyczki według rozdziału 6.2 [Agentów AI](agenci-ai.md#62-chatgpt) |
| narzędzie jest wyłączone w ustawieniach łącznika aplikacji | lista narzędzi łącznika w ustawieniach aplikacji | włączyć narzędzie w ustawieniach łącznika |

Agent w claude.ai i ChatGPT nie widzi narzędzi wysyłki. Bramka celowo ukrywa je przed agentem, ponieważ
korzysta z nich wyłącznie przycisk **Wyślij** w widoku. Agent przygotowuje podgląd, a SMS wysyła pracownik
po kliknięciu przycisku. Opis znajdziesz w rozdziale 7.1 [Agentów AI](agenci-ai.md#71-zatwierdzenie-wysyki).

### Rozmowa nie wyświetla widoków bramki {#agent-widoki}

Objaw: agent przedstawia podgląd wysyłki, przebieg doręczenia albo wyniki kampanii wyłącznie tekstem,
bez widoku z tabelami i przyciskami.

| Przyczyna | Sprawdzenie | Rozwiązanie |
|---|---|---|
| aplikacja nie obsługuje widoków MCP Apps | widoki wyświetlają claude.ai, aplikacje Claude i ChatGPT; Claude Code i n8n korzystają z wersji tekstowej | korzystać z wersji tekstowej i potwierdzać wysyłkę w rozmowie |
| ChatGPT pamięta widoki z chwili dodania wtyczki | widoku brakuje po aktualizacji bramki | kliknąć **Odśwież narzędzia** w ustawieniach wtyczki |
| aplikacja przerwała wywołanie narzędzia | widok wyświetla komunikat „Aplikacja AI przerwała wywołanie narzędzia” | poprosić agenta o ponowienie polecenia |

Widok jest zawsze uzupełniony zwięzłym tekstem, dlatego agent przekazuje te same informacje także
w aplikacji bez widoków.

### Adres bramki nie jest ustawiony {#agent-adres-bramki}

Objaw: aplikacja z logowaniem, na przykład claude.ai albo ChatGPT, zgłasza błąd przy dodawaniu
łącznika i nie otwiera strony połączenia bramki. Odpowiedź bramki zawiera komunikat „Adres bramki nie
jest ustawiony”. Ten sam komunikat agent przekazuje przy próbie utworzenia linku do pliku CSV.

Aplikacja odczytuje z bramki adresy logowania i wymiany tokenów. Bramka buduje je na podstawie
ustawienia **Adres bramki dla aplikacji**, dlatego logowanie wymaga tego ustawienia.

1. W panelu otwórz ekran **Klucze API**.
2. W panelu **Adres bramki dla aplikacji** wpisz adres bramki dostępny z internetu, na przykład
   `https://sms.firma.pl`, bez ścieżki na końcu.
3. Zapisz adres.

Oczekiwany wynik: formularz integracji „Agent AI” nie wyświetla ostrzeżenia o adresie, a adres
`https://<TWOJA-DOMENA>/.well-known/oauth-protected-resource/mcp` zwraca dokument JSON z polem
`resource`. Sprawdzenie opisuje rozdział 2.3 [Agentów AI](agenci-ai.md#23-sprawdzenie-dostepnosci).

Jeżeli wynik jest inny:

- **Adres zaczyna się od `http://`.** Aplikacje z logowaniem wymagają HTTPS z certyfikatem publicznego
  urzędu certyfikacji. Udostępnienie bramki pod domeną opisuje rozdział 6
  [Uruchomienia](uruchomienie.md)
- **Adres wskazuje sieć firmową.** Aplikacje AI łączą się z bramką ze swoich serwerów, dlatego adres
  musi być dostępny z internetu
- **Aplikacja połączyła się wcześniej pod innym adresem.** Usuń łącznik w aplikacji i dodaj go ponownie
  z nowym kodem

### Agent zgłasza przekroczony limit {#agent-limit}

Objaw: agent przekazuje komunikat „Przekroczono limit N żądań na minutę klucza. Spróbuj ponownie za
minutę.” Widok wyświetla wtedy komunikat „Bramka wstrzymała odświeżanie z powodu limitu żądań klucza”
i wznawia odświeżanie samodzielnie po wskazanym czasie.

Każde wywołanie narzędzia i każde odświeżenie widoku liczy się do limitu żądań na minutę klucza API
integracji, tak jak żądanie API. Limit jest wspólny dla wszystkich aplikacji korzystających z klucza.
Najczęstsze przyczyny przekroczenia:

- ChatGPT wywołuje narzędzie „Co mogę?” przed wieloma zadaniami, dlatego jedna rozmowa wykonuje kilka
  dodatkowych wywołań
- widok postępu rozsyłki odświeża się co 30 sekund, a kilka otwartych widoków odświeża się niezależnie
- ten sam klucz obsługuje także inne aplikacje albo integracje o dużym ruchu

Zalecane jest utworzenie osobnego klucza dla integracji agentów, na przykład „Agenci AI”. Limit
podniesiesz w polu **Limit żądań na minutę** formularza klucza, opisanego w rozdziale 4.5
[Uruchomienia](uruchomienie.md#45-klucz-api).

Komunikat „Integracja <nazwa> wykorzystała limit N wysyłek” oznacza inną przyczynę. Szkic przekroczył
ochronę przed burzą integracji, która liczy wyłącznie wysyłki. Komunikat podaje czas, po którym agent
może ponowić próbę. Ustawienia ochrony opisuje rozdział 4.3 [Agentów AI](agenci-ai.md#43-ochrona-przed-burza-i-dziennik).

### Widok nie wczytuje pliku {#plik-nie-wczytuje}

Objaw: widok „Rozsyłka z pliku” wyświetla komunikat zamiast pierwszych wierszy pliku. Przycisk
**Przekaż plik do bramki** jest niedostępny.

Widok odczytuje plik w przeglądarce pracownika, zanim cokolwiek trafi do bramki. Komunikat wskazuje
przyczynę:

| Komunikat | Przyczyna | Rozwiązanie |
|---|---|---|
| Widok nie odczytuje plików .xls z programu Excel 97-2003 | plik zapisano w formacie starszych wersji Excela | zapisać plik w Excelu jako „Skoroszyt programu Excel (.xlsx)” albo „CSV UTF-8” |
| Skoroszyt jest zabezpieczony hasłem | skoroszyt wymaga hasła przy otwarciu | usunąć hasło w Excelu albo zapisać plik jako „CSV UTF-8” |
| Widok nie odczytał skoroszytu, ponieważ plik jest uszkodzony | plik nie jest poprawnym skoroszytem, na przykład został przerwany przy kopiowaniu | zapisać plik w Excelu ponownie albo jako „CSV UTF-8” |
| Przeglądarka nie odczytuje skoroszytów .xlsx w widoku | przeglądarka nie obsługuje rozpakowania skoroszytu | zapisać plik jako „CSV UTF-8” albo zaktualizować przeglądarkę |
| Rozmiar pliku przekracza 20 MB | plik jest większy niż 20 MB | usunąć zbędne kolumny albo podzielić plik |
| Plik zawiera N wierszy danych, a bramka przyjmuje najwyżej 50 000 wierszy | plik przekracza limit odbiorców jednej wysyłki | podzielić plik i wysłać części kolejno |
| Plik zawiera N kolumn, a bramka przyjmuje najwyżej 50 kolumn | plik zawiera zbędne kolumny albo pojedynczą wartość w odległej kolumnie | usunąć z pliku kolumny i wartości, których wysyłka nie wykorzystuje |
| Plik nie zawiera wierszy danych | arkusz jest pusty albo zawiera wyłącznie nagłówek | wybrać właściwy arkusz z listy **Arkusz** albo uzupełnić plik |

Komunikat „Bramka nie przyjęła wszystkich wierszy pliku” pojawia się po kliknięciu **Przekaż plik do
bramki**, gdy połączenie z bramką zostało przerwane w trakcie przekazywania. Wybierz plik ponownie,
a widok przekaże go od początku. Komunikat o limicie żądań klucza nie wymaga działania, ponieważ widok
wznawia przekazywanie samodzielnie.

Gdy widok dzieli wiersze pliku CSV na kolumny w niewłaściwych miejscach, wybierz właściwy separator z listy
**Separator kolumn** w sekcji „Rozpoznanie pliku”. Widok podzieli wtedy wiersze ponownie.

### Polskie znaki w treści są zniekształcone {#plik-polskie-znaki}

Objaw: pierwsze wiersze pliku w widoku „Rozsyłka z pliku” albo gotowe wiadomości w podglądzie zawierają
znak „�” albo przypadkowe znaki w miejscu polskich liter, na przykład „Krak�w” albo „KrakĂłw”.

Widok rozpoznaje kodowanie pliku CSV samodzielnie. Odczytuje UTF-8 ze znacznikiem BOM i bez niego,
Windows-1250, w którym zapisuje Excel dla Windows, oraz MacCentralEurope, w którym zapisuje Excel dla
macOS. Wynik rozpoznania podaje pole **Kodowanie znaków** w sekcji „Rozpoznanie pliku”. Zniekształcone
litery oznaczają, że plik zapisano w innym kodowaniu, na przykład ISO-8859-2, albo połączono w nim
fragmenty z kilku plików o różnych kodowaniach.

Celem procedury jest plik w kodowaniu, które widok odczytuje bez zniekształceń:

1. Otwórz plik w Excelu i sprawdź, czy polskie litery wyświetlają się poprawnie.
2. Wybierz **Plik → Zapisz jako**, a jako typ pliku **CSV UTF-8 (rozdzielany przecinkami)**.
3. W widoku bramki wybierz zapisany plik ponownie.

Oczekiwany wynik: pole **Kodowanie znaków** podaje UTF-8, a pierwsze wiersze danych zawierają poprawne
polskie litery.

Jeżeli litery są zniekształcone już w Excelu, plik powstał z błędnym kodowaniem w systemie, który go
utworzył. Wyeksportuj dane z tego systemu ponownie w kodowaniu UTF-8 albo zapisz je bezpośrednio jako
skoroszyt `.xlsx`, który nie wymaga rozpoznawania kodowania.

## Jak zgłosić problem {#zgloszenie}

Problemy zgłaszasz w serwisie GitHub, w zakładce
[Issues](https://github.com/sqlik/multiinfo-gate/issues) repozytorium bramki. Do zgłoszenia
dołącz:

- numer wersji bramki
- sposób instalacji: Docker albo kontener LXC
- opis kroków, które prowadzą do problemu
- identyfikator zdarzenia ze strony błędu, jeżeli strona go podała
- ostatnie wpisy dziennika, z usuniętymi numerami telefonów (polecenia niżej)
- wynik `df -h`

Numer wersji pokazuje maszt panelu. Gdy panel nie działa, numer podaje polecenie:

```bash
docker compose exec multiinfo-gate node -p "require('/app/package.json').version"
node -p "require('/opt/multiinfo-gate/package.json').version"
```

Pierwsze polecenie dotyczy Dockera, drugie kontenera LXC.

Zgłoszenia w serwisie GitHub są publiczne. Dziennik zawiera numery telefonów abonentów, na
przykład we wpisach `odbior.wiadomosc`. Przed wklejeniem dziennika usuń z niego numery. Poniższe
polecenia wypisują ostatnie 200 wpisów i zastępują każdy ciąg dziewięciu i więcej cyfr znacznikiem
`<numer>`:

```bash
docker compose logs --tail 200 | sed -E 's/[0-9]{9,}/<numer>/g'
journalctl -u multiinfo-gate -n 200 --no-pager | sed -E 's/[0-9]{9,}/<numer>/g'
```

Pierwsze polecenie dotyczy Dockera, drugie kontenera LXC. Przejrzyj wynik przed wklejeniem.
Polecenie nie usuwa danych zapisanych w innej postaci, na przykład adresów e-mail.

Nigdy nie wysyłaj pliku `.env`, klucza głównego, kodów zapasowych, haseł ani plików bazy i kopii.
