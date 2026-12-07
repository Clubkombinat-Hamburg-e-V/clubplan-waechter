// Wächter für den Termin-Import von clubplan: prüft von außerhalb von Supabase, ob der letzte
// erfolgreiche Import höchstens 26 Stunden zurückliegt und die öffentliche Clubliste abrufbar ist.
// Aufgerufen vom Workflow .github/workflows/waechter.yml (täglich und von Hand), getestet in
// pruefen.test.mjs gegen Attrappen der Clubliste und der Issue-Schnittstelle.
// Warum von außen: Import, Warnmail und Sicherung hängen in Supabase an denselben Einträgen und
// Funktionen; fallen die aus, meldet dort niemand etwas. Der Wächter liest nur, was auch die App
// liest (Endpunkt clubs mit dem Publishable-Key), und braucht nur Node ohne Abhängigkeiten.
// Inhalte von Log und Issue: nur Art des Alarms, Stand, Alter und HTTP-Status. Nie Schlüssel,
// Projektadresse, Termin- oder Clubdaten und keine rohen Fehlermeldungen (die können die Adresse
// enthalten).

export const TITEL = 'Termin-Import: Alarm';
export const SCHWELLE_STUNDEN = 26;
export const ZEITLIMIT_MS = 30_000;

// Ruft die Clubliste ab und bewertet ihren Stand. Gibt immer ein Ergebnis zurück, wirft nicht.
// art: 'ok' | 'veraltet' | 'nicht_abrufbar' | 'nicht_eingerichtet'.
// Das Zeitlimit gilt für Antwort und Inhalt zusammen, damit ein hängender Inhalt nicht ewig wartet.
export async function pruefen({
  adresse,
  schluessel,
  jetzt = new Date(),
  schwelleStunden = SCHWELLE_STUNDEN,
  zeitlimitMs = ZEITLIMIT_MS,
}) {
  if (!adresse || !schluessel) return { art: 'nicht_eingerichtet' };
  let status;
  let daten;
  try {
    const signal = AbortSignal.timeout(zeitlimitMs);
    const antwort = await fetch(`${adresse.replace(/\/+$/, '')}/functions/v1/clubs`, {
      method: 'GET',
      // Das Gateway von Supabase nimmt den Publishable-Key nur als Kopfzeile apikey an.
      headers: { apikey: schluessel },
      signal,
    });
    status = antwort.status;
    const text = await antwort.text();
    if (status !== 200) return { art: 'nicht_abrufbar', grund: `HTTP ${status}` };
    daten = JSON.parse(text);
  } catch (fehler) {
    if (fehler?.name === 'TimeoutError' || fehler?.name === 'AbortError')
      return { art: 'nicht_abrufbar', grund: 'Zeitüberschreitung' };
    if (status === 200) return { art: 'nicht_abrufbar', grund: 'HTTP 200 ohne JSON' };
    return { art: 'nicht_abrufbar', grund: 'keine Verbindung' };
  }
  const stand = daten?.stand;
  const standMs = typeof stand === 'string' ? Date.parse(stand) : NaN;
  if (!Number.isFinite(standMs)) return { art: 'nicht_abrufbar', grund: 'HTTP 200 ohne gültigen stand' };
  // Auf eine Nachkommastelle gerundet, damit Log und Issue lesbar bleiben; verglichen wird ungerundet.
  const alterRoh = (jetzt.getTime() - standMs) / 3_600_000;
  const alterStunden = Math.round(alterRoh * 10) / 10;
  if (alterRoh > schwelleStunden) return { art: 'veraltet', stand, alterStunden, schwelleStunden };
  // Stand in der Zukunft heißt Uhrenfehler irgendwo: kein Alarm, aber sichtbar im Log.
  const hinweis = alterRoh < 0 ? 'stand liegt in der Zukunft (Uhrenfehler?)' : undefined;
  return { art: 'ok', stand, alterStunden, hinweis };
}

// Eine Zeile für Log und Issue. Enthält nur Art, Stand, Alter und Grund.
export function beschreiben(ergebnis) {
  switch (ergebnis.art) {
    case 'ok':
      return `in Ordnung: stand ${ergebnis.stand}, Alter ${ergebnis.alterStunden} h` +
        (ergebnis.hinweis ? ` (Hinweis: ${ergebnis.hinweis})` : '');
    case 'veraltet':
      return `Import veraltet: stand ${ergebnis.stand}, Alter ${ergebnis.alterStunden} h (Schwelle ${ergebnis.schwelleStunden} h)`;
    case 'nicht_abrufbar':
      return `Clubliste nicht abrufbar: ${ergebnis.grund}`;
    default:
      return 'nicht eingerichtet: Secret CLUBPLAN_ADRESSE oder CLUBPLAN_SCHLUESSEL fehlt';
  }
}

// GitHub-Namen aus der Variable WAECHTER_EMPFAENGER (durch Komma oder Leerzeichen getrennt, @ optional).
export function empfaengerLesen(text) {
  return (text ?? '').split(/[\s,]+/).map((n) => n.replace(/^@/, '')).filter(Boolean);
}

// Meldet das Ergebnis im Wächter-Repo: Alarm legt das Issue an oder kommentiert das offene (nie zwei
// offene), Erholung kommentiert und schließt es. Ohne offenes Issue und ohne Alarm passiert nichts.
// gh ist die Issue-Schnittstelle (githubSchnittstelle unten oder eine Attrappe im Test).
// Rückgabe: was getan wurde, für Log und Test.
export async function melden({ ergebnis, gh, empfaenger }) {
  if (ergebnis.art === 'nicht_eingerichtet') return 'nichts';
  const offen = await gh.offenesIssue();
  const zeile = beschreiben(ergebnis);
  if (ergebnis.art === 'ok') {
    if (!offen) return 'nichts';
    await gh.kommentieren(offen, `wieder in Ordnung: stand ${ergebnis.stand}, Alter ${ergebnis.alterStunden} h`);
    await gh.schliessen(offen);
    return 'geschlossen';
  }
  const erwaehnung = empfaenger.length
    ? empfaenger.map((n) => `@${n}`).join(' ')
    : '(keine Empfänger hinterlegt: Variable WAECHTER_EMPFAENGER ist leer)';
  const text = `${zeile}\n\n${erwaehnung}\n\nWas zu tun ist: docs/betrieb/totmann.md im Repo clubplan.`;
  if (offen) {
    await gh.kommentieren(offen, text);
    return 'kommentiert';
  }
  await gh.anlegen(TITEL, text);
  return 'angelegt';
}

// Issue-Schnittstelle über die REST-API von GitHub mit dem Token des Workflows. Das offene
// Alarm-Issue erkennt sie am exakten Titel.
export function githubSchnittstelle({ repo, token }) {
  const api = async (pfad, methode = 'GET', inhalt) => {
    const antwort = await fetch(`https://api.github.com/repos/${repo}${pfad}`, {
      method: methode,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
      body: inhalt ? JSON.stringify(inhalt) : undefined,
    });
    if (!antwort.ok) throw new Error(`GitHub ${methode} ${pfad}: HTTP ${antwort.status}`);
    return antwort.json();
  };
  return {
    async offenesIssue() {
      const liste = await api('/issues?state=open&per_page=100');
      return liste.find((i) => !i.pull_request && i.title === TITEL)?.number ?? null;
    },
    anlegen: (titel, text) => api('/issues', 'POST', { title: titel, body: text }),
    kommentieren: (nr, text) => api(`/issues/${nr}/comments`, 'POST', { body: text }),
    schliessen: (nr) => api(`/issues/${nr}`, 'PATCH', { state: 'closed' }),
  };
}

// Ablauf im Workflow: prüfen, loggen, melden, Exit-Code setzen. Ein Alarm endet immer mit Fehler,
// auch wenn das Issue nicht angelegt werden kann, damit die Mail „Run failed“ von GitHub hinausgeht.
// Leere Empfänger-Variable: Das Issue entsteht ohne Erwähnung, der Hinweis steht im Issue-Text.
export async function lauf(umgebung, gh) {
  const schwelleText = (umgebung.SCHWELLE_STUNDEN ?? '').trim();
  const schwelleStunden = schwelleText === '' ? SCHWELLE_STUNDEN : Number(schwelleText);
  if (!Number.isFinite(schwelleStunden) || schwelleStunden < 0) {
    console.log('Schwelle ungültig: nur Zahl ab 0 erlaubt');
    return 1;
  }
  const ergebnis = await pruefen({
    adresse: umgebung.CLUBPLAN_ADRESSE,
    schluessel: umgebung.CLUBPLAN_SCHLUESSEL,
    schwelleStunden,
  });
  console.log(beschreiben(ergebnis));
  if (ergebnis.art === 'nicht_eingerichtet') return 1;
  const empfaenger = empfaengerLesen(umgebung.WAECHTER_EMPFAENGER);
  try {
    console.log(`Issue: ${await melden({ ergebnis, gh, empfaenger })}`);
  } catch (fehler) {
    console.log(`Issue nicht gemeldet: ${fehler.message}`);
    return 1;
  }
  if (ergebnis.art !== 'ok') return 1;
  return 0;
}

// Direktaufruf durch den Workflow (node pruefen.mjs); beim Import im Test passiert nichts.
if (process.argv[1]?.endsWith('pruefen.mjs')) {
  const gh = githubSchnittstelle({ repo: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  process.exitCode = await lauf(process.env, gh);
}
