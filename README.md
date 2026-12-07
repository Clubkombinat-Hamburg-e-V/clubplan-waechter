# clubplan-waechter

Prüft täglich um 12:30 UTC von außerhalb von Supabase, ob der Termin-Import von clubplan läuft: Der letzte erfolgreiche Import (`stand` der öffentlichen Clubliste) darf höchstens 26 Stunden alt sein, und die Clubliste muss abrufbar sein. Sonst scheitert der Lauf, und das Issue „Termin-Import: Alarm“ erwähnt die hinterlegten Empfänger.

Anleitung für Betrieb, Einrichtung und Alarme: `docs/betrieb/totmann.md` im Repo `Clubkombinat-Hamburg-e-V/clubplan`.

| Datei | Zweck |
|---|---|
| `pruefen.mjs` | Prüfung, Issue, Exit-Code |
| `pruefen.test.mjs` | Tests gegen Attrappen (`node --test`) |
| `.github/workflows/waechter.yml` | Zeitplan, Lauf von Hand, Lebenszeichen am 1. des Monats |
| `.github/workflows/tests.yml` | Tests bei Pull Request |
| `lebenszeichen.txt` | Datum des letzten Lebenszeichens (schreibt nur der Workflow) |

Einstellungen des Repos: Secrets `CLUBPLAN_ADRESSE` (`https://<projekt-id>.supabase.co`) und `CLUBPLAN_SCHLUESSEL` (Publishable-Key der App), Variable `WAECHTER_EMPFAENGER` (GitHub-Namen, durch Komma getrennt).
