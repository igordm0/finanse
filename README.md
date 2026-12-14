# Finanse – prywatny tracker wydatków

Aplikacja PWA (GitHub Pages + Firebase). Dane są widoczne tylko dla konta vel1o1337@gmail.com.

Adres po publikacji: **https://igordm0.github.io/finanse/**

## Publikacja na GitHub Pages
1. Na GitHubie utwórz nowe **publiczne** repozytorium o nazwie `finanse`.
2. *Add file → Upload files*: przeciągnij **zawartość** tego folderu (`index.html`, `app.js`, `importer.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, folder `icons`).
3. *Settings → Pages → Source: Deploy from a branch → `main` / `(root)` → Save*.
4. Po ~1 minucie aplikacja działa pod adresem powyżej.

## Instalacja na iPhonie
Safari → otwórz adres → *Udostępnij → Do ekranu początkowego*. Aplikacja działa jak natywna, także offline (zapisy synchronizują się po odzyskaniu sieci).

## Apple Pay → automatyczne dodawanie (Skróty iOS)
1. Skróty → **Automatyzacja** → **+** → **Transakcja**.
2. Wybierz swoje karty w Wallet, zaznacz **Uruchom natychmiast**.
3. Akcje:
   - **Zakoduj URL** (URL Encode) → wejście: *Sprzedawca* (Merchant)
   - **Otwórz URL**:
     `https://igordm0.github.io/finanse/?amount=[Kwota]&merchant=[Zakodowany tekst]`
4. Po płatności aplikacja otwiera się z kwotą i sklepem. Wybierasz kategorię raz, a przy kolejnych płatnościach w tym sklepie kategoria ustawia się sama.

## Import z banku (CSV)
Więcej → Import z banku. Obsługiwane: **PKO BP** (Historia → zakres dat → eksport CSV) i **Revolut** (wyciąg CSV).
- Operacje grupowane po sklepie/odbiorcy, kategorię wybierasz raz na grupę (zapamiętuje się).
- Transakcje wpisane wcześniej ręcznie / przez Apple Pay są rozpoznawane (ta sama kwota ± 2 dni) i nie dublują się.
- Przelewy między własnymi kontami, doładowania Revoluta, przewalutowania i bankomaty zapisują się jako przelewy własne i nie liczą się do wydatków.
- Ponowny import tego samego pliku niczego nie dubluje.

## Struktura danych (Firestore)
```
users/{uid}/transactions/{id}  type, amount (grosze), categoryId, date (RRRR-MM-DD), note, merchant, source
users/{uid}/categories/{id}    name, emoji, color, type, order, hidden
users/{uid}/rules/{sklep}      merchant, categoryId   (zapamiętane kategorie sklepów)
users/{uid}/meta/settings      seeded
```

## Plan
- [x] Etap 1: logowanie, szybkie dodawanie, kategorie, podsumowanie miesiąca, historia, Apple Pay, eksport
- [x] Import CSV z PKO i Revoluta z uzgadnianiem
- [ ] Etap 2: stałe płatności i raty (auto co miesiąc), przychody z godzin pracy
- [ ] Etap 3: budżety na kategorie, cele oszczędnościowe, wykresy
- [ ] Etap 4: majątek i inwestycje, AI do paragonów
