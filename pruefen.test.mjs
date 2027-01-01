// Tests des Wächters (node --test). Die Clubliste ist eine lokale HTTP-Attrappe, die Issue-Schnittstelle
// ein Objekt, das Aufrufe mitschreibt. Jeder Testname trägt das Akzeptanzkriterium (AC-n) aus der
// Beschreibung des Wächters im Repo clubplan (docs/work, Item Totmannschalter).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pruefen, melden, lauf, beschreiben, TITEL } from './pruefen.mjs';

const SCHLUESSEL = 'sb_publishable_GEHEIM123';
const JETZT = new Date('2026-12-07T12:30:00Z');
const stunden = (h) => new Date(JETZT.getTime() - h * 3_600_000).toISOString();

// Attrappe der Clubliste: antwortet nach der zuletzt gesetzten Regel und merkt sich die Kopfzeilen.
let regel = () => ({ status: 200, text: JSON.stringify({ clubs: [], stand: stunden(1) }) });
let letzteKopfzeilen;
const server = http.createServer((anfrage, antwort) => {
  letzteKopfzeilen = anfrage.headers;
  const r = regel(anfrage);
  if (r.haengen) return; // keine Antwort: Zeitüberschreitung
  antwort.writeHead(r.status, { 'content-type': 'application/json' });
  antwort.end(r.text);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const ADRESSE = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());
server.unref();

const antworte = (status, text) => (regel = () => ({ status, text }));
const mitStand = (stand) => antworte(200, JSON.stringify({ clubs: [{ id: 'c1', name: 'Clubdaten' }], stand }));
const pruefe = (extra = {}) => pruefen({ adresse: ADRESSE, schluessel: SCHLUESSEL, jetzt: JETZT, ...extra });

// Attrappe der Issue-Schnittstelle von GitHub mit höchstens einem offenen Alarm-Issue.
function ghAttrappe() {
  const gh = {
    issues: [],
    aufrufe: [],
    async offenesIssue() {
      return gh.issues.find((i) => i.offen)?.nr ?? null;
    },
    async anlegen(titel, text) {
      gh.aufrufe.push(['anlegen', text]);
      gh.issues.push({ nr: gh.issues.length + 1, titel, offen: true, kommentare: [text] });
    },
    async kommentieren(nr, text) {
      gh.aufrufe.push(['kommentieren', text]);
      gh.issues.find((i) => i.nr === nr).kommentare.push(text);
    },
    async schliessen(nr) {
      gh.aufrufe.push(['schliessen']);
      gh.issues.find((i) => i.nr === nr).offen = false;
    },
  };
  return gh;
}

test('AC-1: stand jünger als 26 Stunden ist grün, kein Issue', async () => {
  mitStand(stunden(3));
  const ergebnis = await pruefe();
  assert.equal(ergebnis.art, 'ok');
  assert.equal(ergebnis.alterStunden, 3);
  const gh = ghAttrappe();
  assert.equal(await melden({ ergebnis, gh, empfaenger: ['a'] }), 'nichts');
  assert.equal(gh.aufrufe.length, 0);
});

test('AC-1: stand in der Zukunft ist kein Alarm, aber Hinweis im Log', async () => {
  mitStand(new Date(JETZT.getTime() + 3_600_000).toISOString());
  const ergebnis = await pruefe();
  assert.equal(ergebnis.art, 'ok');
  assert.match(beschreiben(ergebnis), /Zukunft/);
});

test('AC-2: stand älter als 26 Stunden schlägt fehl mit „Import veraltet“ und Alter', async () => {
  mitStand(stunden(27.04));
  const ergebnis = await pruefe();
  assert.equal(ergebnis.art, 'veraltet');
  assert.match(beschreiben(ergebnis), /^Import veraltet: .*Alter 27 h/);
});

test('AC-2: genau 26 Stunden gilt noch als in Ordnung, knapp darüber nicht', async () => {
  mitStand(stunden(26));
  assert.equal((await pruefe()).art, 'ok');
  mitStand(new Date(JETZT.getTime() - 26 * 3_600_000 - 1000).toISOString());
  assert.equal((await pruefe()).art, 'veraltet');
});

test('AC-2: Schwelle von Hand (0 Stunden) löst den Alarm ohne Ausfall aus', async () => {
  mitStand(stunden(0.5));
  assert.equal((await pruefe({ schwelleStunden: 0 })).art, 'veraltet');
});

for (const status of [503, 401, 500]) {
  test(`AC-3: Status ${status} ist „Clubliste nicht abrufbar“ mit Status`, async () => {
    antworte(status, JSON.stringify({ grund: 'kein_stand' }));
    const ergebnis = await pruefe();
    assert.equal(ergebnis.art, 'nicht_abrufbar');
    assert.equal(beschreiben(ergebnis), `Clubliste nicht abrufbar: HTTP ${status}`);
  });
}

test('AC-3: keine Antwort binnen Zeitlimit ist „Zeitüberschreitung“', async () => {
  regel = () => ({ haengen: true });
  const ergebnis = await pruefe({ zeitlimitMs: 200 });
  assert.equal(beschreiben(ergebnis), 'Clubliste nicht abrufbar: Zeitüberschreitung');
});

test('AC-3: Zeitlimit des Wächters ist 30 Sekunden', async () => {
  const { ZEITLIMIT_MS } = await import('./pruefen.mjs');
  assert.equal(ZEITLIMIT_MS, 30_000);
});

test('AC-3: Antwort ohne JSON oder ohne gültigen stand ist „nicht abrufbar“', async () => {
  antworte(200, '<html>Wartung</html>');
  assert.equal(beschreiben(await pruefe()), 'Clubliste nicht abrufbar: HTTP 200 ohne JSON');
  for (const text of ['{"clubs":[]}', '{"clubs":[],"stand":null}', '{"clubs":[],"stand":"gestern"}', 'null']) {
    antworte(200, text);
    assert.equal(beschreiben(await pruefe()), 'Clubliste nicht abrufbar: HTTP 200 ohne gültigen stand', text);
  }
});

test('AC-3: keine Verbindung ist „nicht abrufbar“ ohne rohe Fehlermeldung', async () => {
  const ergebnis = await pruefen({ adresse: 'http://127.0.0.1:1', schluessel: SCHLUESSEL, jetzt: JETZT });
  assert.equal(beschreiben(ergebnis), 'Clubliste nicht abrufbar: keine Verbindung');
});

test('AC-3: fehlendes Secret ist „nicht eingerichtet“, Lauf scheitert ohne Issue', async () => {
  const gh = ghAttrappe();
  for (const umgebung of [{ CLUBPLAN_SCHLUESSEL: SCHLUESSEL }, { CLUBPLAN_ADRESSE: ADRESSE }]) {
    const log = await mitLog(() => lauf(umgebung, gh));
    assert.equal(log.code, 1);
    assert.match(log.text, /^nicht eingerichtet/);
  }
  assert.equal(gh.aufrufe.length, 0);
});

test('AC-4: Alarm legt genau ein Issue mit Erwähnung an, zweiter Alarm kommentiert, Erholung schließt', async () => {
  const gh = ghAttrappe();
  const alarm = { art: 'veraltet', stand: stunden(30), alterStunden: 30, schwelleStunden: 26 };
  assert.equal(await melden({ ergebnis: alarm, gh, empfaenger: ['jendric', 'zweite'] }), 'angelegt');
  assert.equal(gh.issues[0].titel, TITEL);
  assert.match(gh.issues[0].kommentare[0], /@jendric @zweite/);
  assert.equal(await melden({ ergebnis: alarm, gh, empfaenger: ['jendric', 'zweite'] }), 'kommentiert');
  assert.equal(gh.issues.length, 1);
  assert.equal(gh.issues[0].kommentare.length, 2);
  const ok = { art: 'ok', stand: stunden(2), alterStunden: 2 };
  assert.equal(await melden({ ergebnis: ok, gh, empfaenger: [] }), 'geschlossen');
  assert.match(gh.issues[0].kommentare[2], /^wieder in Ordnung: stand /);
  assert.equal(gh.issues[0].offen, false);
  // Neuer Alarm nach Erholung: neues Issue, weil keines mehr offen ist.
  assert.equal(await melden({ ergebnis: alarm, gh, empfaenger: ['jendric'] }), 'angelegt');
  assert.equal(gh.issues.filter((i) => i.offen).length, 1);
});

test('AC-4: Empfänger aus der Variable (Komma, Leerzeichen, @), leer heißt Issue ohne Erwähnung', async () => {
  mitStand(stunden(40));
  const gh = ghAttrappe();
  const umgebung = { CLUBPLAN_ADRESSE: ADRESSE, CLUBPLAN_SCHLUESSEL: SCHLUESSEL, WAECHTER_EMPFAENGER: '@a, b  c' };
  assert.equal((await mitLog(() => lauf(umgebung, gh))).code, 1);
  assert.match(gh.issues[0].kommentare[0], /@a @b @c/);
  const gh2 = ghAttrappe();
  assert.equal((await mitLog(() => lauf({ ...umgebung, WAECHTER_EMPFAENGER: '' }, gh2))).code, 1);
  assert.doesNotMatch(gh2.issues[0].kommentare[0], /@/);
  assert.match(gh2.issues[0].kommentare[0], /keine Empfänger hinterlegt/);
});

test('AC-4: Issue anlegen scheitert, Lauf endet trotzdem mit Fehler', async () => {
  mitStand(stunden(40));
  const gh = ghAttrappe();
  gh.anlegen = async () => {
    throw new Error('GitHub POST /issues: HTTP 503');
  };
  const log = await mitLog(() => lauf({ CLUBPLAN_ADRESSE: ADRESSE, CLUBPLAN_SCHLUESSEL: SCHLUESSEL }, gh));
  assert.equal(log.code, 1);
  assert.match(log.text, /Issue nicht gemeldet/);
});

test('AC-4: grüner Lauf endet mit 0, Schwelle von Hand wird gelesen, ungültige abgelehnt', async () => {
  mitStand(stunden(1));
  const umgebung = { CLUBPLAN_ADRESSE: ADRESSE, CLUBPLAN_SCHLUESSEL: SCHLUESSEL };
  assert.equal((await mitLog(() => lauf(umgebung, ghAttrappe()))).code, 0);
  assert.equal((await mitLog(() => lauf({ ...umgebung, SCHWELLE_STUNDEN: '0' }, ghAttrappe()))).code, 1);
  assert.equal((await mitLog(() => lauf({ ...umgebung, SCHWELLE_STUNDEN: 'x' }, ghAttrappe()))).code, 1);
});

test('AC-5: Abruf mit Publishable-Key als Kopfzeile apikey, GET auf /functions/v1/clubs', async () => {
  let pfad;
  let methode;
  regel = (anfrage) => {
    pfad = anfrage.url;
    methode = anfrage.method;
    return { status: 200, text: JSON.stringify({ clubs: [], stand: stunden(1) }) };
  };
  await pruefen({ adresse: `${ADRESSE}/`, schluessel: SCHLUESSEL, jetzt: JETZT });
  assert.equal(methode, 'GET');
  assert.equal(pfad, '/functions/v1/clubs');
  assert.equal(letzteKopfzeilen.apikey, SCHLUESSEL);
});

test('AC-5: Log und Issue enthalten weder Schlüssel noch Adresse noch Club-/Termindaten', async () => {
  const faelle = [
    () => mitStand(stunden(40)),
    () => antworte(503, JSON.stringify({ grund: 'kein_stand', termine: ['Termindaten'] })),
    () => antworte(200, 'Termindaten ohne JSON'),
    () => (regel = () => ({ haengen: true })),
  ];
  for (const fall of faelle) {
    fall();
    const gh = ghAttrappe();
    const umgebung = { CLUBPLAN_ADRESSE: ADRESSE, CLUBPLAN_SCHLUESSEL: SCHLUESSEL, WAECHTER_EMPFAENGER: 'a' };
    const ergebnis = await pruefen({ adresse: ADRESSE, schluessel: SCHLUESSEL, zeitlimitMs: 200 });
    await melden({ ergebnis, gh, empfaenger: ['a'] });
    const log = regel().haengen ? { text: beschreiben(ergebnis) } : await mitLog(() => lauf(umgebung, gh));
    const alles = log.text + JSON.stringify(gh.issues) + beschreiben(ergebnis);
    for (const verboten of [SCHLUESSEL, ADRESSE, '127.0.0.1', 'Clubdaten', 'Termindaten'])
      assert.ok(!alles.includes(verboten), `${verboten} in Ausgabe`);
  }
});

// Fängt console.log während eines Laufs ab und gibt Exit-Code und Text zurück.
async function mitLog(f) {
  const zeilen = [];
  const original = console.log;
  console.log = (...teile) => zeilen.push(teile.join(' '));
  try {
    const code = await f();
    return { code, text: zeilen.join('\n') };
  } finally {
    console.log = original;
  }
}
