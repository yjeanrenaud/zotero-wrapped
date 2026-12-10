// Zotero Wrapped analytics. Pure functions: loadLibrary(db) reads a sql.js Database; computeWrapped(lib, year) returns stats.
const ZW = (() => {
  const q = (db, sql) => {
    const r = db.exec(sql);
    if (!r.length) return [];
    const { columns, values } = r[0];
    return values.map(v => Object.fromEntries(columns.map((c, i) => [c, v[i]])));
  };
  const hasTable = (db, t) => q(db, `SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`).length > 0;
  const hasCol = (db, t, c) => q(db, `PRAGMA table_info(${t})`).some(r => r.name === c);
  const safe = (fn, fallback) => { try { return fn(); } catch (e) { console.warn(e); return fallback; } };
  const parseAdded = s => new Date(String(s).replace(' ', 'T') + 'Z');
  // with a fixed time zone (used for the demo), the returned Date's local fields show that zone's wall clock
  const wallClock = tz => {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    return s => {
      const p = {}; for (const x of f.formatToParts(parseAdded(s))) p[x.type] = +x.value;
      return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    };
  };

  // Zotero titles can hold rich text markup (<i>, <b>, <sub>, <sup>, <span class="nocase">); keep the words only
  const richToPlain = v => decodeEntities(String(v ?? '').replace(/<\/?(i|b|em|strong|sub|sup|sc|span)(\s[^>]*)?>/gi, '')).replace(/\s+/g, ' ').trim();
  // web saves can carry HTML entities (&amp;, &#8217;) in their titles
  const decodeEntities = s => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') { const c = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return c ? String.fromCodePoint(c) : m; }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[k];
  });
  const SKIP_TYPES = new Set(['attachment', 'note', 'annotation']);
  const VENUE_FIELDS = ['publicationTitle', 'proceedingsTitle', 'conferenceName', 'repository', 'websiteTitle', 'blogTitle',
    'forumTitle', 'encyclopediaTitle', 'dictionaryTitle', 'programTitle', 'bookTitle', 'institution', 'university', 'publisher'];

  // ---- abstracts: hedges, claims and sample sizes, read as words only ----
  const HEDGE = /\b(may|might|could|possibly|potentially|likely|seems? to|appears? to|suggest(?:s|ed|ing)?)\b/g;
  const CLAIM = /\b(?:we|our (?:results|findings|data|analyses))\s+(?:also\s+|further\s+)?(?:find|found|show|showed|shown|demonstrate|demonstrated|reveal|revealed|establish|established|prove|proved|confirm|confirmed)\b|\b(?:results|findings)\s+(?:show|showed|demonstrate|demonstrated|reveal|revealed|confirm|confirmed)\b/g;
  const N_EQ = /\b[Nn]\s*=\s*(\d{1,3}(?:,\d{3})+|\d+)\b/g;
  const N_WORD = /\b(\d{1,3}(?:,\d{3})+|\d{2,7})\s+(?:[A-Za-z-]+\s+){0,2}?(?:participants|developers|students|people|adults|children|respondents|engineers|employees|workers|teachers|patients|users|programmers|individuals|undergraduates|women|men|parents|infants|adolescents|volunteers|subjects)\b/g;
  const toInt = v => parseInt(String(v).replace(/,/g, ''), 10);
  // abstract bingo: the same 25 squares for everyone, free square in the middle
  const BINGO = [
    ['novel', /\bnovel\b/], ['to our knowledge', /\bto (?:the best of )?our knowledge\b/], ['little is known', /\blittle is known\b|\bgaps? in (?:the )?(?:literature|research|knowledge)\b|\bremains? (?:unclear|poorly understood)\b/], ['future research', /\bfuture (?:research|work|studies)\b/], ['framework', /\bframeworks?\b/],
    ['implications', /\bimplications?\b/], ['robust', /\brobust(?:ly|ness)?\b/], ['significantly', /\bsignificant(?:ly)?\b/], ['mixed methods', /\bmixed[- ]methods?\b/], ['we propose', /\bwe propose\b/],
    ['in this paper', /\bin this (?:paper|article|study)\b/], ['landscape', /\blandscapes?\b/], ['FREE', null], ['leverage', /\bleverag(?:e|es|ed|ing)\b/], ['nuanced', /\bnuanced?\b/],
    ['first to', /\b(?:the )?first (?:study )?to\b/], ['promising', /\bpromising\b/], ['paradigm', /\bparadigms?\b/], ['holistic', /\bholistic\b/], ['systematic review', /\bsystematic (?:literature )?reviews?\b/],
    ['insights', /\binsights?\b/], ['limitations', /\blimitations?\b/], ['meta-analysis', /\bmeta-?analys[ie]s\b/], ['crucial', /\bcrucial\b/], ['shed light', /\bsheds? (?:new )?light\b/]];
  function abstractFacts(raw) {
    const text = String(raw || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const words = text ? text.split(' ').length : 0;
    if (words < 3 || /^(no abstract|abstract not available|n\/a)/i.test(text)) return null;
    const low = text.replace(/\bMay\s+\d/g, '').toLowerCase();  // "May 2020" is a month, not a hedge
    const ns = [];
    for (const m of text.matchAll(N_EQ)) ns.push(toInt(m[1]));
    for (const m of text.matchAll(N_WORD)) { if (/\b(?:million|thousand|billion|hundred|percent|per cent)\b/i.test(m[0])) continue; const v = toInt(m[1]); if (/,/.test(m[1]) || v < 1900 || v > 2100) ns.push(v); }
    const bingo = BINGO.map(([, re]) => re && re.test(low) ? '1' : '0').join('');
    return { words, bingo, hedges: (low.match(HEDGE) || []).length, claims: (low.match(CLAIM) || []).length,
             ns: [...new Set(ns.filter(v => v >= 2 && v <= 10000000))], short: words <= 40 ? text : null };
  }

  // personal library + synced group libraries (feeds excluded), with item counts
  function listLibraries(db) {
    if (!hasTable(db, 'items')) throw new Error("This doesn't look like a Zotero database (no items table).");
    if (!hasTable(db, 'libraries')) return { libs: [{ id: 1, type: 'user', name: 'My Library' }], myID: null };
    const libs = q(db, `SELECT l.libraryID id, l.type type, ${hasTable(db, 'groups') ? 'g.name' : 'NULL'} name FROM libraries l
      ${hasTable(db, 'groups') ? 'LEFT JOIN groups g ON g.libraryID=l.libraryID' : ''} WHERE l.type IN ('user','group') ORDER BY l.type DESC, name`)
      .map(l => ({ ...l, name: l.type === 'user' ? 'My Library' : (l.name || `Group ${l.id}`) }));
    const myID = safe(() => { const r = q(db, `SELECT value FROM settings WHERE setting='account' AND key='userID'`)[0]; return r ? +r.value : null; }, null);
    return { libs, myID };
  }

  function loadLibrary(db, opts = {}) {
    const addedToDate = opts.timeZone ? wallClock(opts.timeZone) : parseAdded;
    if (!hasTable(db, 'items')) throw new Error("This doesn't look like a Zotero database (no items table).");
    const typesT = hasTable(db, 'itemTypesCombined') ? 'itemTypesCombined' : 'itemTypes';
    const fieldsT = hasTable(db, 'fieldsCombined') ? 'fieldsCombined' : 'fields';
    const ids = (opts.ids && opts.ids.length ? opts.ids : [1]).map(Number).filter(Number.isFinite);
    const userLib = `(${ids.join(',')})`;
    const notDel = hasTable(db, 'deletedItems') ? `AND i.itemID NOT IN (SELECT itemID FROM deletedItems)` : '';
    // in group libraries, optionally drop items another member created (unsynced items have no creator yet and are kept)
    const mine = opts.mineOnly && opts.myID && hasTable(db, 'groupItems')
      ? `AND i.itemID NOT IN (SELECT itemID FROM groupItems WHERE createdByUserID IS NOT NULL AND createdByUserID != ${Number(opts.myID)})` : '';

    const all = q(db, `SELECT i.itemID id, t.typeName type, i.dateAdded added FROM items i
      JOIN ${typesT} t ON t.itemTypeID=i.itemTypeID WHERE i.libraryID IN ${userLib} ${notDel} ${mine}`);
    const byId = new Map();
    const items = [];
    for (const r of all) {
      r.date = addedToDate(r.added);
      byId.set(r.id, r);
      if (!SKIP_TYPES.has(r.type)) { r.creators = []; r.tags = []; r.cols = []; items.push(r); }
    }
    const reg = new Map(items.map(i => [i.id, i]));

    safe(() => {
      const fl = ['title', 'date', 'abstractNote', ...VENUE_FIELDS].map(f => `'${f}'`).join(',');
      for (const r of q(db, `SELECT d.itemID id, f.fieldName name, v.value value FROM itemData d
          JOIN ${fieldsT} f ON f.fieldID=d.fieldID JOIN itemDataValues v ON v.valueID=d.valueID WHERE f.fieldName IN (${fl})`)) {
        const it = reg.get(r.id); if (!it) continue;
        if (r.name === 'title') it.title = richToPlain(r.value);
        else if (r.name === 'abstractNote') it.abs = abstractFacts(r.value);
        else if (r.name === 'date') { const y = parseInt(String(r.value).slice(0, 4)); if (y > 1000 && y < 2100) it.pubYear = y; }
        else { const v = richToPlain(r.value); if (v) { it.venues = it.venues || {}; it.venues[r.name] = v; } }
      }
    });
    for (const it of items) if (it.venues) it.venue = VENUE_FIELDS.map(f => it.venues[f]).find(Boolean);
    // the demo ships counts worked out ahead of time, so publishers' abstracts aren't republished
    if (hasTable(db, 'zwAbstractFacts')) safe(() => {
      const bg = hasCol(db, 'zwAbstractFacts', 'bingo') ? 'bingo' : 'NULL bingo';
      for (const r of q(db, `SELECT itemID id, words, hedges, claims, ns, ${bg} FROM zwAbstractFacts`)) {
        const it = reg.get(r.id); if (it && !it.abs) it.abs = { words: r.words, hedges: r.hedges, claims: r.claims, ns: JSON.parse(r.ns || '[]'), short: null, bingo: r.bingo || null };
      }
    });

    safe(() => {
      // each item type has a main creator in Zotero (author for articles, programmer for software, presenter for talks, director for films)
      const hasTypes = hasTable(db, 'creatorTypes');
      const primary = new Map();
      if (hasTypes && hasTable(db, 'itemTypeCreatorTypes')) safe(() => {
        for (const r of q(db, `SELECT t.typeName t, ct.creatorType c FROM itemTypeCreatorTypes x JOIN ${typesT} t ON t.itemTypeID=x.itemTypeID
            JOIN creatorTypes ct ON ct.creatorTypeID=x.creatorTypeID WHERE x.primaryField=1`)) primary.set(r.t, r.c);
      });
      const role = hasTypes ? '(SELECT creatorType FROM creatorTypes ct WHERE ct.creatorTypeID=ic.creatorTypeID)' : "'author'";
      for (const r of q(db, `SELECT ic.itemID id, c.firstName first, c.lastName last, c.fieldMode mode, ic.orderIndex ord, ${role} role
          FROM itemCreators ic JOIN creators c ON c.creatorID=ic.creatorID ORDER BY ic.itemID, ic.orderIndex`)) {
        const it = reg.get(r.id); if (!it) continue;
        const name = r.mode === 1 ? (r.last || '') : [r.first, r.last].filter(Boolean).join(' ');
        if (name.trim()) (it._all || (it._all = [])).push({ name: name.trim(), ord: r.ord, role: r.role || 'author' });
      }
      // counted as the item's creators: its main creators; if it has none, its editors.
      // editors and translators of items that do have main creators are kept apart, as "behind the scenes"
      // (series editors are left out: a book series lists the same ones on every volume)
      const MAIN_FALLBACK = new Set(['author', 'programmer', 'presenter', 'podcaster', 'director', 'artist', 'performer', 'interviewee', 'cartographer', 'inventor', 'sponsor', 'creator', 'contributor']);
      const BACKSTAGE = new Set(['editor', 'translator']);
      for (const it of items) {
        const all = it._all || []; delete it._all;
        const main = primary.get(it.type);
        let mains = all.filter(c => main ? c.role === main : MAIN_FALLBACK.has(c.role));
        let back = all.filter(c => BACKSTAGE.has(c.role));
        if (!mains.length) { mains = back.filter(c => c.role === 'editor'); back = back.filter(c => c.role !== 'editor'); }
        it.creators = mains.map(({ name, ord }) => ({ name, ord }));
        it.backstage = back.map(({ name, role }) => ({ name, role }));
      }
    });
    safe(() => {
      for (const r of q(db, `SELECT it.itemID id, t.name name, it.type auto FROM itemTags it JOIN tags t ON t.tagID=it.tagID`)) {
        const it = reg.get(r.id); if (it) it.tags.push({ name: String(r.name).trim(), auto: r.auto === 1 });
      }
    });

    const collections = safe(() => {
      const delC = hasTable(db, 'deletedCollections') ? `AND collectionID NOT IN (SELECT collectionID FROM deletedCollections)` : '';
      const rows = q(db, `SELECT collectionID id, collectionName name, parentCollectionID parent FROM collections WHERE libraryID IN ${userLib} ${delC}`);
      const m = new Map(rows.map(r => [r.id, { ...r, items: [] }]));
      for (const c of m.values()) {
        const parts = [c.name]; let p = c.parent, depth = 0, guard = 0;
        while (p && m.has(p) && guard++ < 50) { parts.unshift(m.get(p).name); p = m.get(p).parent; depth++; }
        c.path = parts.join(' › '); c.depth = depth;
      }
      for (const r of q(db, `SELECT collectionID cid, itemID id FROM collectionItems`)) {
        const c = m.get(r.cid), it = reg.get(r.id);
        if (c && it) { c.items.push(it); it.cols.push(c); }
      }
      // each folder also holds everything in its subfolders, each item once
      for (const c of m.values()) c.kids = [];
      for (const c of m.values()) if (c.parent && c.parent !== c.id && m.has(c.parent)) m.get(c.parent).kids.push(c);
      const roll = (c, path) => {
        if (c.all) return c.all;
        const s = new Set(c.items);
        if (!path.has(c)) { path.add(c); for (const k of c.kids) for (const it of roll(k, path)) s.add(it); path.delete(c); }
        return (c.all = s);
      };
      for (const c of m.values()) roll(c, new Set());
      return [...m.values()];
    }, []);

    const attachments = safe(() => {
      const lr = hasCol(db, 'itemAttachments', 'lastRead') ? 'a.lastRead' : 'NULL';
      // in group libraries Zotero keeps each person's reading position in syncedSettings, keyed by the file's item key
      const readKeys = new Set(safe(() => hasTable(db, 'syncedSettings')
        ? q(db, `SELECT setting FROM syncedSettings WHERE setting LIKE 'lastRead\\_%' ESCAPE '\\' OR setting LIKE 'lastPageIndex\\_%' ESCAPE '\\'`)
            .map(r => String(r.setting).split('_').pop()) : [], []));
      const pages = new Map(safe(() => hasTable(db, 'fulltextItems') && hasCol(db, 'fulltextItems', 'totalPages')
        ? q(db, `SELECT itemID id, totalPages n FROM fulltextItems WHERE totalPages > 0 AND totalPages <= 5000`).map(r => [r.id, r.n]) : [], []));
      return q(db, `SELECT a.itemID id, a.parentItemID parent, a.contentType ct, ${lr} lastRead, i.key key FROM itemAttachments a JOIN items i ON i.itemID=a.itemID`)
        .filter(a => byId.has(a.id))
        .map(a => ({ ...a, pages: pages.get(a.id) || 0, lastRead: a.lastRead || (readKeys.has(a.key) ? 1 : null), date: byId.get(a.id).date }));
    }, []);
    const hasLastRead = safe(() => hasCol(db, 'itemAttachments', 'lastRead'), false);

    const annotations = safe(() => hasTable(db, 'itemAnnotations')
      ? q(db, `SELECT n.itemID id, n.parentItemID att, n.type type, n.color color FROM itemAnnotations n`)
          .filter(a => byId.has(a.id)).map(a => ({ ...a, date: byId.get(a.id).date }))
      : [], []);
    const notes = all.filter(r => r.type === 'note');
    safe(() => { const p = new Map(q(db, `SELECT itemID id, parentItemID parent FROM itemNotes`).map(r => [r.id, r.parent]));
      for (const n of notes) n.parent = p.get(n.id) || null; });
    const retracted = new Set(safe(() => hasTable(db, 'retractedItems') ? q(db, `SELECT itemID id FROM retractedItems`).map(r => r.id) : [], []));

    return { items, collections, attachments, annotations, notes, retracted, hasLastRead, hasAnnotations: hasTable(db, 'itemAnnotations') };
  }

  // ---------- text / topics ----------
  /*const STOP = new Set(`a an the and or but nor of in on at to for from by with without within into onto over under about across after
    before between through during against among toward towards via vs versus as is are was were be been being do does did can could
    should would may might must will shall not no yes it its this that these those there their they them we our you your he she his
    her i me my than then so such also more most less least very how what when where which who whom why while whether if
    new using use used toward based study studies analysis approach approaches evidence effect effects role results result
    review systematic toward case paper towards investigation investigating examining exploring understanding implications
    perspective perspectives framework introduction chapter part vol volume edition one two three first second among non
    meta does predict future longitudinal measuring rethinking hidden costs meets matters predictor large-scale`.split(/\s+/));*/
  //YJ 
  // I wanted to support more languages, I don't want a string of stopwords, because it's hard to manage, imho
  const STOP_CSV = /*STOPWORDS_CSV*/null ?? (typeof module !== 'undefined'
  ? require('fs').readFileSync(require('path').join(__dirname, 'stopwords.csv'), 'utf8') : '');
  const STOP_LANGS = ['en', 'de', 'fr'];   
  const STOP = parseStopwords(STOP_CSV);
  
  const tokenize = s => String(s || '').toLowerCase().replace(/[’']s\b/g, '').replace(/[’']/g, '').replace(/[^\p{L}\p{N}\-]+/gu, ' ')
    .split(/\s+/).map(w => w.replace(/^-+|-+$/g, '')).filter(Boolean);

  // web saves often end in " - Site Name", " | Journal" or " - Author, 2014"; drop a short tail like that
  const stripSuffix = s => {
    let t = String(s || '');
    const pre = t.match(/^((?:[A-Z][\w.&]*\s?){1,3})\s[-–—|]\s(.+)$/);  // "SciELO Brazil - Real title…"
    if (pre && pre[2].split(/\s+/).length >= 6) t = pre[2];
    for (let k = 0; k < 2; k++) {
      const m = t.match(/^(.*\S)\s+[-–—|]\s+([^-–—|]+)$/);
      const tail = m && m[2].trim();
      if (m && (tail.split(/\s+/).length <= 5 || /,.*(,|…|\.\.\.|\d{4})/.test(tail)) && m[1].split(/\s+/).length >= 3) t = m[1]; else break;
    }
    return t;
  };
  function docTerms(title) {
    const out = new Set();
    for (const seg of stripSuffix(title).split(/[,:;?!.()\[\]"“”—–|\/]+|\s-\s/)) addTerms(seg, out);
    return out;
  }
  function addTerms(seg, out) {
    const toks = tokenize(seg).filter(w => !/^\d+$/.test(w));
    const ok = w => w.length > 2 && !STOP.has(w);
    for (let i = 0; i < toks.length; i++) {
      if (ok(toks[i])) out.add(toks[i]);
      if (i + 1 < toks.length && ok(toks[i]) && ok(toks[i + 1])) out.add(toks[i] + ' ' + toks[i + 1]);
      if (i + 2 < toks.length && ok(toks[i]) && ok(toks[i + 2]) && (ok(toks[i + 1]) || ['of', 'in', 'for', 'on'].includes(toks[i + 1])))
        out.add(toks.slice(i, i + 3).join(' '));
    }
  }
  function docFreq(items) {
    const df = new Map();
    for (const it of items) for (const t of it._terms) df.set(t, (df.get(t) || 0) + 1);
    return df;
  }
  // keep the longest phrasing when a shorter term is mostly explained by a longer one
  function suppress(terms, df) {
    const kept = [];
    for (const t of terms) {
      const n = t.split(' ').length;
      const dominated = kept.some(k => k !== t && (` ${k} `).includes(` ${t} `) && df.get(k) >= 0.6 * df.get(t));
      if (dominated) continue;
      // if a longer term containing t is coming later with similar df, prefer it
      const longer = terms.find(k => k.split(' ').length > n && (` ${k} `).includes(` ${t} `) && df.get(k) >= 0.6 * df.get(t));
      if (longer && !kept.includes(longer)) { kept.push(longer); continue; }
      if (!kept.includes(t)) kept.push(t);
    }
    return kept;
  }
  // how fun a title is to read on a card: questions, quotes and lively words up; reviews and long titles down
  const LIVELY = /\b(why|how|what|when|who|myth|myths|paradox|surpris\w*|secret\w*|brillian\w*|genius|rockstars?|heroes|hero|superstars?|imposter|impostor|lonel\w*|burnout|chaos|hidden|dark|magic|trust|friends?|fun|play\w*|curiosity|curious|wise|wisdom|joy|happiness|love|fear|weird|strange|lucky|luck|beyond|rethinking|bands|tribes?|smart|stupid|lazy|failure|mistakes?)\b/gi;
  const delight = t => {
    const s = String(t || ''), n = s.length;
    let v = 0;
    if (s.includes('?')) v += 3;
    if (/[“"]/.test(s)) v += 2;
    v += Math.min(3, (s.match(LIVELY) || []).length) * 2;
    if (/\b(review|meta-?analy\w*|literature|systematic|scoping|handbook|proceedings|chapter|guidelines?|framework|protocol)\b/i.test(s)) v -= 4;
    v -= n > 110 ? 3 : n > 85 ? 1 : 0;
    if (n < 18) v -= 2;
    return v;
  };
  const weightOf = t => [0, 0.55, 1.6, 1.9][Math.min(3, t.split(' ').length)];
  // words that are true of almost any academic library; they can appear inside phrases but are never a topic alone
  const GENERIC = new Set(`science sciences scientific research researcher researchers study studies data analysis analyses
    theory theories theoretical model models modeling modelling method methods methodology methodological approach review
    paper papers evidence findings finding process processes system systems impact impacts factor factors practice practices
    perspective journal field fields development design outcome outcomes performance quality assessment management
    application applications challenge challenges opportunity opportunities issue issues insight insights lesson lessons
    overview report guide handbook introduction proceedings conference international annual special open human humans
    people social world life work change changes time use uses user users role effect case experience experiences knowledge
    information technology technologies understanding empirical experimental experiment experiments survey trial trials
    sample samples test testing measure measures toward towards beyond critical current recent general global multiple
    different level levels based driven related specific key early high low big small good better best making
    developing proposed novel improving enhancing assessing evaluating examining investigating identifying applying
    effective effectiveness potential important significant comprehensive integrated integrating emerging future
    preliminary pilot predicting new
    psychological cognitive behavioral behavioural emotional individual individuals collective group groups
    organizational educational clinical personal online library wiley sciencedirect springer jstor`.split(/\s+/));
  const isGeneric = t => t.split(' ').every(w => GENERIC.has(w) || STOP.has(w));

  // ---------- main ----------
  // the same library cut down to one folder and its subfolders
  function scopeTo(lib, folderId) {
    const root = lib.collections.find(c => c.id === folderId);
    if (!root) return lib;
    const byId = new Map(lib.collections.map(c => [c.id, c]));
    const under = c => { let p = c.parent, guard = 0; while (p && guard++ < 50) { if (p === root.id) return true; p = byId.get(p) && byId.get(p).parent; } return false; };
    const ids = new Set([...root.all].map(i => i.id));
    const atts = lib.attachments.filter(a => ids.has(a.parent)), attIds = new Set(atts.map(a => a.id));
    const cut = root.path + ' › ';
    return { ...lib, root,
      items: lib.items.filter(i => ids.has(i.id)),
      collections: lib.collections.filter(under).map(c => ({ ...c, path: c.path.startsWith(cut) ? c.path.slice(cut.length) : c.path, depth: c.depth - root.depth - 1 })),
      attachments: atts, annotations: lib.annotations.filter(a => attIds.has(a.att)), notes: lib.notes.filter(n => ids.has(n.parent)) };
  }

  function computeWrapped(lib, year, opts = {}) {
    if (opts.folder != null) lib = scopeTo(lib, opts.folder);
    const hidden = new Set((opts.hidden || []).map(s => String(s).toLowerCase()));
    // example titles: the demo uses the "lively" score; real libraries get a random draw that stays put for one visit (seed)
    const seed = opts.seed || 1;
    const draw = id => { let h = (id * 2654435761 ^ seed * 40503) >>> 0; h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13; return h; };
    const order = list => opts.pick === 'lively'
      ? list.map((x, k) => ({ x, k, s: delight(stripSuffix(x.title)) })).sort((p, q) => q.s - p.s || p.k - q.k).map(p => p.x)
      : list.slice().sort((p, q) => draw(p.id) - draw(q.id));
    // a lone past-tense word (developed, based, proposed…) is almost never a topic on its own
    const usable = t => !isGeneric(t) && !hidden.has(t) && !(!t.includes(' ') && /ed$/.test(t));
    const inYear = d => d.getFullYear() === year;
    const items = lib.items.filter(i => inYear(i.date));
    const before = lib.items.filter(i => i.date.getFullYear() < year);
    const prevYear = lib.items.filter(i => i.date.getFullYear() === year - 1);
    // titles that are a web page's boilerplate rather than the work's name say nothing about topics
    const JUNK = /^(apa psycnet|just a moment|redirecting|access denied|page not found|sign in|log in|sciencedirect|attention required|untitled)\b/i;
    for (const it of lib.items) if (!it._terms) it._terms = JUNK.test(String(it.title || '').trim()) ? new Set() : docTerms(it.title);
    // the same paper saved more than once (often into two libraries) is one paper: cards about what you read count it once,
    // keeping its first save; cards about what you did (saves, timing, tags, folders) count every copy
    const workKey = i => { const t = tokenize(stripSuffix(i.title)).join(' '); return t.split(' ').length >= 4 ? t + '|' + (i.pubYear || '') : null; };
    const oneEach = list => { const seen = new Set(); return list.slice().sort((a, b) => a.date - b.date).filter(i => { const k = workKey(i); if (!k) return true; if (seen.has(k)) return false; seen.add(k); return true; }); };
    const works = oneEach(items), worksBefore = oneEach(before);
    const S = { year, scope: lib.root ? lib.root.name : null, n: items.length, total: lib.items.filter(i => i.date.getFullYear() <= year).length, prevN: prevYear.length };
    if (!items.length) return S;

    // time
    const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const byDay = new Map();
    for (const it of items) { const k = dayKey(it.date); (byDay.get(k) || byDay.set(k, []).get(k)).push(it); }
    const [bingeDay, bingeItems] = [...byDay.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    S.binge = { day: bingeDay, n: bingeItems.length, titles: order(bingeItems.filter(i => i.title)).map(i => stripSuffix(i.title).trim()).slice(0, 3) };
    S.activeDays = byDay.size;
    // longest run of consecutive calendar days with at least one save
    const keys = [...byDay.keys()].sort(), toDate = k => { const [yy, mm, dd] = k.split('-').map(Number); return new Date(yy, mm - 1, dd); };
    let best = { n: 0 }, run = null;
    for (const k of keys) {
      const d = toDate(k);
      if (run && Math.round((d - run.last) / 864e5) === 1) { run.n++; run.last = d; } else run = { n: 1, first: d, last: d };
      if (run.n > best.n) best = { n: run.n, first: run.first, last: run.last };
    }
    S.streak = best;
    S.firstDate = toDate(keys[0]); S.lastDate = toDate(keys[keys.length - 1]);
    S.months = Array(12).fill(0); S.hours = Array(24).fill(0); S.weekdays = Array(7).fill(0);
    for (const it of items) { S.months[it.date.getMonth()]++; S.hours[it.date.getHours()]++; S.weekdays[it.date.getDay()]++; }
    S.peakHour = S.hours.indexOf(Math.max(...S.hours));
    S.peakMonth = S.months.indexOf(Math.max(...S.months));
    S.peakWeekday = S.weekdays.indexOf(Math.max(...S.weekdays));
    S.nightShare = [22, 23, 0, 1, 2, 3, 4].reduce((a, h) => a + S.hours[h], 0) / S.n;
    S.weekendShare = (S.weekdays[0] + S.weekdays[6]) / S.n;

    // people & venues
    const count = (arr, key) => { const m = new Map(); for (const x of arr) { const k = key(x); if (k) m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]); };
    S.authors = count(works.flatMap(i => [...new Set(i.creators.map(c => c.name))]), x => x).slice(0, 5);
    S.uniqueAuthors = new Set(works.flatMap(i => i.creators.map(c => c.name))).size;
    // behind the scenes: one person who edited or translated at least 5 of this year's saves
    {
      const key = c => c.role + '|' + c.name;
      const top = count(works.flatMap(i => [...new Set((i.backstage || []).map(key))]), x => x)[0];
      S.backstage = top && top[1] >= 5 ? { name: top[0].split('|')[1], role: top[0].split('|')[0], n: top[1] } : null;
    }
    // the same journal typed different ways (case, spacing) counts once, shown in its most common spelling
    const venueKey = v => v.toLowerCase().replace(/\s+/g, ' ').trim();
    const spell = new Map(); for (const i of works) if (i.venue) { const k = venueKey(i.venue), m = spell.get(k) || new Map(); m.set(i.venue, (m.get(i.venue) || 0) + 1); spell.set(k, m); }
    S.venues = count(works, i => i.venue && venueKey(i.venue)).slice(0, 5).map(([k, n]) => [[...spell.get(k)].sort((a, b) => b[1] - a[1])[0][0], n]);
    S.types = count(works, i => i.type);
    S.preprintShare = works.filter(i => i.type === 'preprint' || /arxiv|psyarxiv|biorxiv|medrxiv|ssrn|osf/i.test(i.venue || '')).length / works.length;

    // era
    const yrs = works.filter(i => i.pubYear).map(i => i.pubYear).sort((a, b) => a - b);
    if (yrs.length) {
      S.medianPub = yrs[Math.floor(yrs.length / 2)];
      const oldest = works.filter(i => i.pubYear).sort((a, b) => a.pubYear - b.pubYear)[0];
      S.oldest = { year: oldest.pubYear, title: oldest.title };
      S.freshShare = yrs.filter(y => y >= year - 1).length / yrs.length;
    }

    // ---------- topics ----------
    const dfY = docFreq(works), dfB = docFreq(worksBefore);
    const nY = works.length, nB = Math.max(worksBefore.length, 1);
    const minDf = nY >= 60 ? 3 : 2;
    // evergreen: single words that fill a big share of your titles every year, so they say little about this one
    const evergreen = new Set();
    if (worksBefore.length >= 50) for (const [t, c] of dfB) if (!t.includes(' ') && usable(t) && c / nB > 0.06 && (dfY.get(t) || 0) / nY > 0.06) evergreen.add(t);
    S.evergreen = [...evergreen].sort((a, b) => dfY.get(b) - dfY.get(a)).slice(0, 2);
    S.hidden = [...hidden];
    const cands = [...dfY.entries()].filter(([t, c]) => c >= minDf && usable(t) && !evergreen.has(t)).map(([t]) => t)
      .sort((a, b) => dfY.get(b) * weightOf(b) - dfY.get(a) * weightOf(a));
    const topTerms = suppress(cands.slice(0, 120), dfY);
    // evergreen words are left out of the other topic cards but listed here, marked with a tree
    S.topics = [...topTerms.slice(0, 8 - S.evergreen.length).map(t => ({ term: t, n: dfY.get(t) })),
      ...S.evergreen.map(t => ({ term: t, n: dfY.get(t), ever: true }))].sort((a, b) => b.n - a.n);

    if (worksBefore.length >= 20) {
      const rising = topTerms.filter(t => dfY.get(t) >= minDf).map(t => {
        const rY = (dfY.get(t) + 0.5) / (nY + 1), rB = ((dfB.get(t) || 0) + 0.5) / (nB + 1);
        return { term: t, n: dfY.get(t), lift: rY / rB, before: dfB.get(t) || 0 };
      }).sort((a, b) => b.lift * Math.log(1 + b.n) - a.lift * Math.log(1 + a.n));
      // phrases qualify at a lower count than single words, since a phrase is far more specific
      const big = rising.filter(r => r.lift > 1.5 && r.n >= Math.max(3, (r.term.includes(' ') ? 0.015 : 0.03) * nY));
      // prefer phrases: a two- or three-word phrase says far more than a single word
      const phrases = big.filter(r => r.term.includes(' '));
      S.obsession = phrases[0] || big[0] || null;
      S.rising = [S.obsession, ...phrases.filter(r => r !== S.obsession)].filter(Boolean).slice(0, 4);
      // phrases only: a lone word like "source" is usually a fragment of "open source" or "source code"
      const pastTerms = suppress([...dfB.entries()].filter(([t, c]) => c >= 5 && t.includes(' ') && usable(t) && !evergreen.has(t)).map(([t]) => t)
        .sort((a, b) => dfB.get(b) * weightOf(b) - dfB.get(a) * weightOf(a)).slice(0, 80), dfB);
      S.fading = pastTerms.map(t => ({ term: t, before: dfB.get(t), n: dfY.get(t) || 0,
        ratio: (((dfY.get(t) || 0) + 0.5) / (nY + 1)) / ((dfB.get(t) + 0.5) / (nB + 1)) }))
        .filter(r => r.ratio < 0.5 && r.n < r.before && !S.topics.some(x => x.term === r.term)).sort((a, b) => a.ratio - b.ratio || b.before - a.before)[0] || null;
    }

    // genres: greedy co-occurrence clusters over top terms
    const docsOf = new Map(topTerms.slice(0, 40).map(t => [t, new Set(works.filter(i => i._terms.has(t)).map(i => i.id))]));
    const jac = (a, b) => { let x = 0; for (const v of a) if (b.has(v)) x++; return x / (a.size + b.size - x || 1); };
    const clusters = [];
    for (const [t, ds] of docsOf) {
      let best = null, bj = 0;
      for (const c of clusters) { const j = jac(ds, c.seed); if (j > bj) { bj = j; best = c; } }
      if (best && bj >= 0.12) { best.terms.push(t); for (const d of ds) best.docs.add(d); }
      else if (clusters.length < 10) clusters.push({ terms: [t], seed: ds, docs: new Set(ds) });
    }
    const ranked = clusters.sort((a, b) => b.docs.size - a.docs.size);
    const describe = c => {
        const ts = [];
        for (const t of c.terms.slice().sort((a, b) => (b.includes(' ') - a.includes(' ')))) if (!ts.some(k => (` ${k} `).includes(` ${t} `) || (` ${t} `).includes(` ${k} `))) ts.push(t);
        return { name: ts.slice(0, 2).join(' × '), short: ts[0], extra: ts.slice(2, 4), share: c.docs.size / nY };
      };
    S.genres = ranked.slice(0, 5).map(describe);
    // seasons can use a few more clusters than the genres card shows, so a month spent on a smaller topic still gets its era
    const gc = ranked.slice(0, 8);
    S.seasonGenres = gc.map(describe);

    // topic seasons + one title per month
    const annByItem = new Map();
    { const attP = new Map(lib.attachments.map(a => [a.id, a.parent]));
      for (const a of lib.annotations) { const p = attP.get(a.att); if (p) annByItem.set(p, (annByItem.get(p) || 0) + 1); } }
    const lastM = Math.max(...works.map(i => i.date.getMonth()));
    S.monthly = [];
    for (let m = 0; m <= lastM; m++) {
      const mi = works.filter(i => i.date.getMonth() === m);
      const counts = gc.map(c => mi.filter(i => c.docs.has(i.id)).length);
      const best = counts.length ? counts.indexOf(Math.max(...counts)) : -1;
      // -1: a quiet month (fewer than 3 papers); -2: a busy month that fits none of the big topics
      const g = mi.length < 3 ? -1 : counts[best] > 0 ? best : -2;
      const terms = g >= 0 ? gc[g].terms : [];
      const scored = mi.filter(i => i.title).map(i => ({ i, ann: annByItem.get(i.id) || 0,
        fit: terms.filter(t => i._terms.has(t)).length, len: Math.abs(i.title.length - 80) }))
        .sort((a, b) => b.ann - a.ann || b.fit - a.fit || a.len - b.len || a.i.id - b.i.id);
      // the demo passes hand-picked titles (by opening words); everyone else gets the rule above
      const want = opts.monthPicks && opts.monthPicks[m];
      const pinned = want && mi.find(i => i.title && i.title.toLowerCase().startsWith(want));
      const pick = pinned ? { i: pinned, ann: annByItem.get(pinned.id) || 0 } : scored[0];
      S.monthly.push({ m, n: mi.length, g, title: pick ? pick.i.title : null, ann: pick ? pick.ann : 0 });
    }
    S.eras = [];
    for (const r of S.monthly) {
      const last = S.eras[S.eras.length - 1];
      if (last && last.g === r.g) last.to = r.m; else S.eras.push({ g: r.g, from: r.m, to: r.m });
    }

    // deep dive: the era built on the most niche topic, with one lively example paper from it
    const nicheEras = S.eras.filter(e => e.g >= 0).sort((x, y) => gc[x.g].docs.size - gc[y.g].docs.size || (y.to - y.from) - (x.to - x.from));
    if (nicheEras.length >= 2) {
      const e = nicheEras[0];
      const pool = works.filter(i => i.title && gc[e.g].docs.has(i.id) && i.date.getMonth() >= e.from && i.date.getMonth() <= e.to);
      const pick = order(pool)[0];
      if (pick) S.spotlight = { from: e.from, to: e.to, g: e.g, title: stripSuffix(pick.title).trim() };
    }
    // title habits
    const titles = works.filter(i => i.title && i._terms.size).map(i => stripSuffix(i.title).trim());
    if (titles.length >= 10) {
      const words = t => t.split(/\s+/).filter(Boolean).length;
      const TICS = [['Toward(s)…', /^towards?\b/i], ['Beyond…', /^beyond\b/i], ['Rethinking…', /^re-?thinking\b/i],
        ['On…', /^on\s/i], ['Why…', /^why\b/i], ['How…', /^how\b/i], ['When…', /^when\b/i], ['What…', /^what\b/i],
        ['Does…?', /^(does|do|is|are|can|should)\b.*\?/i], ['The case for…', /^the case (for|against)\b/i],
        ['A meta-analysis', /meta-?analy/i], ['…: A review', /\b(systematic |scoping )?review\b/i], ['Revisited', /\brevisited\b/i]];
      S.titleStats = {
        n: titles.length,
        colon: titles.filter(t => /:\s/.test(t)).length / titles.length,
        question: titles.filter(t => t.includes('?')).length / titles.length,
        avgWords: titles.reduce((a, t) => a + words(t), 0) / titles.length,
        longest: titles.slice().sort((a, b) => words(b) - words(a))[0],
        shortest: titles.filter(t => words(t) >= 3).sort((a, b) => words(a) - words(b) || a.length - b.length)[0],
        tics: TICS.map(([k, re]) => [k, titles.filter(t => re.test(t)).length]).filter(x => x[1] >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3),
      };
      S.titleStats.longestWords = words(S.titleStats.longest);
    }

    // tags
    const manual = items.flatMap(i => i.tags.filter(t => !t.auto).map(t => t.name));
    S.tags = count(manual, x => x).slice(0, 6);
    S.taggedShare = items.filter(i => i.tags.some(t => !t.auto)).length / items.length;
    const firstUse = new Map();
    for (const it of lib.items) for (const t of it.tags) if (!t.auto) {
      const d = firstUse.get(t.name); if (!d || it.date < d) firstUse.set(t.name, it.date);
    }
    S.newTags = S.tags.length ? count(manual.filter(t => inYear(firstUse.get(t))), x => x).slice(0, 3) : [];
    S.autoTagCount = new Set(items.flatMap(i => i.tags.filter(t => t.auto).map(t => t.name))).size;

    // collections: each folder's count includes its subfolders, each item once
    const latest = new Date(Math.max(...items.map(i => +i.date)));
    const inLib = new Set(lib.collections.map(c => c.id));
    const cs = lib.collections.map(c => {
      const all = [...c.all], yItems = all.filter(i => inYear(i.date)), dates = all.map(i => +i.date);
      return { id: c.id, parent: inLib.has(c.parent) ? c.parent : null, name: c.name, path: c.path, depth: c.depth, total: all.length, n: yItems.length,
        first: dates.length ? new Date(Math.min(...dates)) : null, last: dates.length ? new Date(Math.max(...dates)) : null,
        nPrev: all.filter(i => i.date.getFullYear() === year - 1).length };
    });
    const csById = new Map(cs.map(c => [c.id, c]));
    const kidsOf = c => cs.filter(k => k.parent === c.id);
    const descOf = c => { const out = []; for (const k of kidsOf(c)) out.push(k, ...descOf(k)); return out; };
    const busy = list => list.filter(c => c.n > 0).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
    const tops = busy(cs.filter(c => !c.parent));
    const filedN = items.filter(i => i.cols.length).length;
    S.nCollections = cs.length;
    S.collectionHead = null; S.topCollections = []; S.collectionBreakdown = false;
    if (tops.length) {
      const head = tops[0], kids = busy(kidsOf(head));
      // when one folder holds at least half of this year's filed items, list its subfolders instead
      S.collectionBreakdown = kids.length >= 2 && head.n >= 0.5 * filedN;
      S.collectionHead = { ...head, nSub: descOf(head).length };
      S.topCollections = (S.collectionBreakdown ? kids : tops).slice(0, 5);
    }
    // skip a new folder if a folder above it is also new
    const hasAncestorIn = (c, set) => { let p = c.parent, g = 0; while (p && g++ < 50) { if (set.has(p)) return true; p = csById.get(p) && csById.get(p).parent; } return false; };
    const born = cs.filter(c => c.first && inYear(c.first) && c.n >= 2), bornIds = new Set(born.map(c => c.id));
    S.newCollections = born.filter(c => !hasAncestorIn(c, bornIds)).sort((a, b) => b.n - a.n).slice(0, 3);
    const quietCut = new Date(latest); quietCut.setMonth(quietCut.getMonth() - 4);
    S.abandoned = cs.filter(c => c.n >= 3 && c.last < quietCut && inYear(c.last)).sort((a, b) => b.n - a.n || a.depth - b.depth)[0] || null;
    S.ghost = cs.filter(c => c.nPrev >= 5 && c.n === 0).sort((a, b) => b.nPrev - a.nPrev || a.depth - b.depth)[0] || null;
    S.unfiled = lib.root ? 0 : items.filter(i => !i.cols.length).length;
    S.longestName = cs.slice().sort((a, b) => b.name.length - a.name.length)[0] || null;
    S.deepest = cs.slice().sort((a, b) => b.depth - a.depth)[0] || null;
    S.collectionsTouched = cs.filter(c => c.n > 0).length;

    // reading vs hoarding
    const yIds = new Set(items.map(i => i.id));
    const docs = lib.attachments.filter(a => yIds.has(a.parent) && /pdf|epub|html/i.test(a.ct || ''));
    const annByAtt = new Map();
    for (const a of lib.annotations) annByAtt.set(a.att, (annByAtt.get(a.att) || 0) + 1);
    const withFile = new Set(docs.map(a => a.parent));
    const opened = new Set(docs.filter(a => a.lastRead || annByAtt.get(a.id)).map(a => a.parent));
    S.withFile = withFile.size; S.opened = opened.size;
    // the pile: page counts Zotero's full-text index recorded for this year's PDFs
    const pdfs = docs.filter(a => /pdf/i.test(a.ct || ''));
    S.pages = pdfs.reduce((s, a) => s + (a.pages || 0), 0);
    S.pdfCount = pdfs.length; S.pdfWithPages = pdfs.filter(a => a.pages).length;
    // many libraries have the lastRead column but almost no values (reading elsewhere, older Zotero); then "opened" means nothing
    const files = lib.attachments.filter(a => /pdf|epub|html/i.test(a.ct || ''));
    const annAtts = new Set(lib.annotations.map(a => a.att));
    const recorded = files.filter(a => a.lastRead || annAtts.has(a.id)).length;
    S.canTellOpened = (lib.hasLastRead || lib.hasAnnotations) && recorded >= Math.max(10, 0.1 * files.length);
    const yAnn = lib.annotations.filter(a => inYear(a.date));
    S.annotations = yAnn.length;
    S.annColors = count(yAnn, a => (a.color || '').toLowerCase()).slice(0, 4);
    const attParent = new Map(lib.attachments.map(a => [a.id, a.parent]));
    const titleOf = new Map(lib.items.map(i => [i.id, i.title]));
    const perPaper = count(yAnn, a => attParent.get(a.att));
    S.mostAnnotated = perPaper[0] ? { title: titleOf.get(perPaper[0][0]) || 'Untitled', n: perPaper[0][1] } : null;
    S.papersAnnotated = perPaper.length;
    S.notes = lib.notes.filter(n => inYear(n.date)).length;
    // how you keep your library: organizing signals Zotero records, whatever app you read in
    const notedIds = new Set(lib.notes.map(n => n.parent).filter(Boolean));
    const annotatedIds = new Set(lib.annotations.map(a => attParent.get(a.att)).filter(Boolean));
    const H = { filed: 0, tagged: 0, noted: 0, annotated: 0, untouched: 0 };
    for (const it of items) {
      const f = it.cols.length > 0, t = it.tags.some(x => !x.auto), no = notedIds.has(it.id), an = annotatedIds.has(it.id);
      H.filed += f; H.tagged += t; H.noted += no; H.annotated += an; H.untouched += !(f || t || no || an);
    }
    const sh = k => H[k] / S.n;
    S.habits = { ...H, n: S.n, fileShare: S.withFile / S.n };
    // the rarer habits count for more: one note in ten saves is a stronger habit than filing every tenth paper
    const styles = [['Filer', sh('filed')], ['Tagger', sh('tagged')], ['Note-Taker', sh('noted') * 3], ['Annotator', sh('annotated') * 3]]
      .sort((x, y) => y[1] - x[1]);
    const rawTop = Math.max(sh('filed'), sh('tagged'), sh('noted'), sh('annotated'));
    S.habits.style = sh('untouched') > 0.5 || rawTop < 0.15 ? 'Collector' : styles[0][0];
    S.habits.share = { Filer: sh('filed'), Tagger: sh('tagged'), 'Note-Taker': sh('noted'), Annotator: sh('annotated'), Collector: sh('untouched') }[S.habits.style];
    // abstracts
    const withAbs = works.filter(i => i.abs);
    if (withAbs.length) {
      const hedgeItems = withAbs.filter(i => i.abs.hedges > 0), claimItems = withAbs.filter(i => i.abs.claims > 0);
      const mostHedged = [...withAbs].sort((a, b) => b.abs.hedges - a.abs.hedges || a.id - b.id)[0];
      const sized = withAbs.flatMap(i => i.abs.ns.map(n => ({ n, title: i.title || 'Untitled' })));
      sized.sort((a, b) => b.n - a.n);
      const byWords = [...withAbs].sort((a, b) => a.abs.words - b.abs.words || a.id - b.id);
      S.abstracts = {
        n: withAbs.length, hedge: hedgeItems.length, claim: claimItems.length,
        mostHedged: mostHedged.abs.hedges >= 3 ? { title: mostHedged.title || 'Untitled', n: mostHedged.abs.hedges } : null,
        biggest: sized[0] || null, smallest: sized.length > 1 ? sized[sized.length - 1] : null, sizedPapers: new Set(withAbs.filter(i => i.abs.ns.length).map(i => i.id)).size,
        shortest: { title: byWords[0].title || 'Untitled', words: byWords[0].abs.words, text: byWords[0].abs.short },
        longest: { title: byWords[byWords.length - 1].title || 'Untitled', words: byWords[byWords.length - 1].abs.words },
        totalWords: withAbs.reduce((t, i) => t + i.abs.words, 0),
      };
      // bingo: a square is stamped when any abstract from the year uses its phrase
      const carded = withAbs.filter(i => i.abs.bingo);
      if (carded.length >= 5) {
        const counts = BINGO.map(([label, re], k) => re ? carded.filter(i => i.abs.bingo[k] === '1').length : -1);
        const on = counts.map(c => c !== 0);
        const LINES = [...[0, 1, 2, 3, 4].map(r => [0, 1, 2, 3, 4].map(c => r * 5 + c)), ...[0, 1, 2, 3, 4].map(c => [0, 1, 2, 3, 4].map(r => r * 5 + c)),
          [0, 6, 12, 18, 24], [4, 8, 12, 16, 20]];
        const wins = LINES.filter(l => l.every(k => on[k]));
        const closest = Math.min(...LINES.map(l => l.filter(k => !on[k]).length));
        const ranked = counts.map((c, k) => [BINGO[k][0], c]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
        S.abstracts.bingo = { n: carded.length, squares: BINGO.map(([label], k) => ({ label, n: counts[k], on: on[k], win: wins.some(l => l.includes(k)) })),
          wins: wins.length, stamped: on.filter(Boolean).length - 1, closest, top: ranked[0] || null,
          never: counts.map((c, k) => [BINGO[k][0], c]).filter(x => x[1] === 0).map(x => x[0]) };
      }
    }
    S.retractedYear = items.filter(i => lib.retracted.has(i.id)).length;
    S.retractedAll = lib.items.filter(i => lib.retracted.has(i.id)).length;

    // archetype
    const untouched = S.habits.untouched / S.n;
    const arche = [
      { k: 'Midnight Archivist', s: (S.nightShare - 0.18) * 4, why: `${Math.round(S.nightShare * 100)}% of your saves happened between 10 PM and 5 AM.` },
      { k: 'Hoarder', s: S.n >= 30 ? (untouched - 0.5) * 3 : -1, why: `You never filed, tagged, noted or marked up ${Math.round(untouched * 100)}% of what you saved. They're waiting with your old cable collection.` },
      { k: 'Highlighter', s: S.papersAnnotated ? (S.annotations / S.papersAnnotated - 12) / 12 : -1, why: `${Math.round(S.annotations / Math.max(1, S.papersAnnotated))} highlights per paper you marked up.` },
      { k: 'Time Traveler', s: S.medianPub ? (year - S.medianPub - 6) / 6 : -1, why: `Your median paper was published in ${S.medianPub}.` },
      { k: 'Preprint Chaser', s: (S.preprintShare - 0.2) * 4, why: `${Math.round(S.preprintShare * 100)}% of your saves were preprints. Peer review is a vibe.` },
      { k: 'Binge Researcher', s: (S.binge.n - 15) / 15, why: `You saved ${S.binge.n} items in a single day. It's a sprint, not a marathon!` },
    ].sort((a, b) => b.s - a.s);
    S.archetype = arche[0].s > 0 ? arche[0] : { k: 'Steady Scholar', why: 'Consistent, organized, suspiciously well-adjusted.' };
    S.runnerUp = arche[1] && arche[1].s > 0 ? arche[1] : null;
    return S;
  }
  return { listLibraries, loadLibrary, computeWrapped, scopeTo, docTerms, tokenize, abstractFacts };
})();
if (typeof module !== 'undefined') module.exports = ZW;
