/**
 * ADMENSION sourced-network smart shuffle v3.0 (2026-12-18)
 *
 * Left and right side slots shuffle smart between TWO sourced networks
 * that permit the creator revenue-share model:
 *   - Adsterra (classic display/native banners for the side rails)
 *   - Monetag (PropellerAds publisher side)
 * Written manager approval is required from EACH network before its
 * code goes live. Google AdSense NEVER runs on ADMENSION — AdSense
 * lives on separate surfaces. Anchors must never swap to AdSense.
 *
 * Waterfall per side slot, fail-closed:
 *   1. Direct 72-hour sponsor wins its slot (never overwritten here).
 *   2. Sourced networks, smart-shuffled (see below), fill gaps only.
 *   3. House fallback: exact-page creatives from ad_config.json,
 *      labelled "House", when both networks are disabled/unfilled.
 *
 * Smart shuffle:
 *   - Left and right start on OPPOSITE networks; the starting network
 *     alternates per slot and rotates per pageview, so neither side
 *     is permanently first for either network.
 *   - Fill-rate weighting: success/fail per network is stored in
 *     localStorage; the weighted pick favours the network that
 *     actually fills, with epsilon exploration so the other network
 *     keeps getting chances to prove itself.
 *   - No duplicates: the same network never fills both sides at once,
 *     and house creatives are distinct per side.
 *
 * SETUP (Gary, after signup + written approval from a network):
 * paste that network's scriptUrl + zone IDs below, set its
 * enabled: true, AND set "network_enabled": true in ad_config.json.
 * Until then both networks stay disabled and house fills the rails.
 * Timers, ToS, interstitial flow and the VALLIS gate are untouched;
 * VALLIS containers are never filled.
 */
(function(){
  'use strict';

  var CFG = {
    // Sourced networks — FILL IN AFTER SIGNUP + WRITTEN APPROVAL (each)
    networks: {
      adsterra: {
        enabled: false,       // true only after Adsterra written approval
        provider: 'adsterra',
        scriptUrl: '',        // Zone script URL from Adsterra dashboard
        zoneId: '',           // Default zone/placement ID
        verticalZoneId: '',   // Vertical zone for side rails (160x600/300x600)
        bannerZoneId: '',     // Banner zone (728x90)
        nativeZoneId: '',     // Native zone for in-content
      },
      monetag: {
        enabled: false,       // true only after Monetag written approval
        provider: 'monetag',  // PropellerAds publisher side
        scriptUrl: '',        // Zone script URL from Monetag dashboard
        zoneId: '',           // Default zone/placement ID
        verticalZoneId: '',   // Vertical zone for side rails (160x600/300x600)
        bannerZoneId: '',     // Banner zone (728x90)
        nativeZoneId: '',     // Native zone for in-content
      },
    },
    shuffle: {
      epsilon: 0.10,          // exploration rate for the weighted pick
      fillTimeoutMs: 2500,    // wait for network fill before falling through
      storageKey: 'admension.adshuffle.v1',
    },
    // House fallback config (exact-page creatives live in ad_config.json;
    // embedded copy is only used if that fetch fails).
    house: {
      configUrl: '',          // derived from this script's src when empty
      rotationSeconds: 30,    // matches shared footer rotation
      creatives: [
        { id: 'winter-sale', text: 'itch Winter Sale: 18 packs, all for $6.50 \u2014 ends Jan 5.', url: 'https://itch.io/s/233015/winter-sale-2026' },
        { id: 'geometric-relic-ciphers', text: 'Geometric Relic Ciphers \u2014 $1 on itch.io.', url: 'https://garebearproductionz.itch.io/geometric-relic-ciphers' },
        { id: 'void-relic-gate', text: 'Void Relic Gate \u2014 $2.50 on itch.io.', url: 'https://garebearproductionz.itch.io/void-relic-gate' },
        { id: 'stone-throne', text: 'Stone Throne \u2014 free on itch.io.', url: 'https://garebearproductionz.itch.io/stone-throne' },
        { id: 'hub-plugins', text: 'FreeEQ8 and more plugins at TizWildin Entertainment HUB.', url: 'https://garebear99.github.io/TizWildinEntertainmentHUB/' },
        { id: 'gatorrent', text: 'Gatorrent pool: share 2% of verified bandwidth, earn eggs in-platform.', url: 'https://garebear99.github.io/Gatorrent/' },
        { id: 'lucid', text: 'Lucid Terminal \u2014 synth-first platform, LuciferAI built in.', url: 'https://github.com/GareBear99/lucid-terminal' },
      ],
    },
    // Every geo routes to the sourced networks. No AdSense route exists.
    tierRouting: { 1: 'sourced-network', 2: 'sourced-network', 3: 'sourced-network' },
    checkInterval: 500,
  };
  // Back-compat: older code referenced CFG.network (the Adsterra slot).
  CFG.network = CFG.networks.adsterra;

  var NETWORK_KEYS = ['adsterra', 'monetag'];
  var state = {
    geoTier: 2,
    networkLoaded: {},        // per-network script load state
    fillAttempts: {},
    filledBy: {},             // slotId -> 'sponsor'|'adsterra'|'monetag'|'house'
    usedNetworks: {},         // network key -> slotId (no duplicate sides)
    usedCreatives: {},        // house creative id -> slotId
    configNetworkEnabled: false, // ad_config.json network_enabled (fail-closed)
    stats: null,
    rotation: 0,
  };

  /* ---------- geo (unchanged from v2) ---------- */
  function detectGeoTier(){
    try{
      var cache = JSON.parse(localStorage.getItem('admension.geo_cache') || '{}');
      if(cache.geoTier) { state.geoTier = cache.geoTier; return; }
    }catch(e){}
    var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if(/America\/(New_York|Chicago|Denver|Los_Angeles|Toronto|Vancouver)/.test(tz) ||
       /Europe\/(London|Dublin)/.test(tz) || /Australia/.test(tz)) {
      state.geoTier = 1;
    } else if(/Europe\//.test(tz) || /Asia\/(Tokyo|Singapore|Hong_Kong|Seoul)/.test(tz)) {
      state.geoTier = 2;
    } else {
      state.geoTier = 3;
    }
  }

  /* ---------- shuffle stats (fill-rate weighting) ---------- */
  function loadStats(){
    var fresh = { adsterra: { ok: 0, fail: 0 }, monetag: { ok: 0, fail: 0 }, rotation: 0 };
    try{
      var raw = JSON.parse(localStorage.getItem(CFG.shuffle.storageKey) || 'null');
      if(raw && typeof raw === 'object'){
        NETWORK_KEYS.forEach(function(k){
          if(raw[k] && typeof raw[k].ok === 'number' && typeof raw[k].fail === 'number'){
            fresh[k] = { ok: Math.max(0, raw[k].ok|0), fail: Math.max(0, raw[k].fail|0) };
          }
        });
        if(typeof raw.rotation === 'number') fresh.rotation = raw.rotation|0;
      }
    }catch(e){}
    state.stats = fresh;
    state.rotation = fresh.rotation;
    return fresh;
  }
  function saveStats(){
    try{
      state.stats.rotation = state.rotation;
      localStorage.setItem(CFG.shuffle.storageKey, JSON.stringify(state.stats));
    }catch(e){}
  }
  function fillRate(key){
    var s = state.stats[key];
    // Laplace smoothing: unseen networks start neutral, never zero.
    return (s.ok + 1) / (s.ok + s.fail + 2);
  }
  function recordResult(key, ok){
    if(ok) state.stats[key].ok++; else state.stats[key].fail++;
    saveStats();
  }
  // Epsilon-greedy weighted pick of the starting network.
  function pickStartNetwork(random){
    var r = (typeof random === 'function') ? random : Math.random;
    if(r() < CFG.shuffle.epsilon){
      // Explore: favour the less-tried network so its rate can be learned.
      var a = state.stats.adsterra, m = state.stats.monetag;
      var aTried = a.ok + a.fail, mTried = m.ok + m.fail;
      if(aTried !== mTried) return aTried < mTried ? 'adsterra' : 'monetag';
      return r() < 0.5 ? 'adsterra' : 'monetag';
    }
    var wa = fillRate('adsterra'), wm = fillRate('monetag');
    return r() < wa / (wa + wm) ? 'adsterra' : 'monetag';
  }
  // Order for a slot: slots alternate their starting network, and the
  // pageview rotation flips which slot gets the weighted pick first.
  // Left (slot 0) and right (slot 1) therefore start opposite.
  function orderForSlot(slotIndex, startNetwork){
    var first = ((slotIndex + state.rotation) % 2 === 0)
      ? startNetwork
      : (startNetwork === 'adsterra' ? 'monetag' : 'adsterra');
    return first === 'adsterra' ? ['adsterra', 'monetag'] : ['monetag', 'adsterra'];
  }

  /* ---------- house creatives from ad_config.json ---------- */
  function configUrl(){
    if(CFG.house.configUrl) return CFG.house.configUrl;
    try{
      var scripts = document.querySelectorAll('script[src*="ad-fallback"]');
      var src = scripts.length ? scripts[scripts.length - 1].getAttribute('src') : '';
      if(src) return src.replace(/src\/ad-fallback\.js.*$/, 'ad_config.json');
    }catch(e){}
    return 'ad_config.json';
  }
  function validCreatives(list){
    return Array.isArray(list) && list.length > 0 && list.every(function(x){
      return x && typeof x.text === 'string' && x.text &&
        typeof x.url === 'string' && /^https:\/\//.test(x.url);
    });
  }
  function loadHouseConfig(done){
    if(!window.fetch){ done(); return; }
    fetch(configUrl()).then(function(r){ return r.ok ? r.json() : null; })
      .then(function(c){
        if(c && typeof c === 'object'){
          // Fail-closed double gate: networks need BOTH their own
          // enabled flag AND network_enabled in ad_config.json.
          state.configNetworkEnabled = c.network_enabled === true;
          if(validCreatives(c.creatives)) CFG.house.creatives = c.creatives;
          if(c.footer && typeof c.footer.rotation_seconds === 'number' &&
             c.footer.rotation_seconds > 0){
            CFG.house.rotationSeconds = c.footer.rotation_seconds;
          }
        }
        done();
      }).catch(function(){ done(); });
  }
  function houseCreativeForSlot(slotIndex){
    var list = CFG.house.creatives;
    if(!validCreatives(list)) return null;
    // Deterministic offset per slot: left and right (and any adjacent
    // slots) always show different creatives; reuse only wraps after
    // every creative has had a slot (hidden page rails included).
    if(list.length === 1 && slotIndex > 0) return null; // never duplicate sides
    var base = Math.floor(Date.now() / (CFG.house.rotationSeconds * 1000));
    var c = list[(base + slotIndex) % list.length];
    state.usedCreatives[c.id || c.url] = slotIndex;
    return c;
  }

  /* ---------- slot discovery ---------- */
  function isVallis(el){
    var id = (el.id || '').toLowerCase();
    var page = (el.getAttribute && (el.getAttribute('data-page') || '')).toLowerCase();
    return id.indexOf('vallis') !== -1 || page === 'vallis';
  }
  function isSideRail(el){
    if(!el || !el.id || isVallis(el)) return false;
    var id = el.id.toLowerCase();
    if(/banner|tall|footer|bottom|sticky|in-content/.test(id)) return false;
    return /rail|left|right|vertical/.test(id) ||
      (el.getAttribute && el.getAttribute('data-ad-type') === 'VERTICAL');
  }
  function collectSlots(){
    var slots = [], seen = {};
    // Side sponsor stickies first (left, then right): their bodies are
    // the visible left/right slots; head + Hide/close stay untouched.
    ['sideLeftBox', 'sideRightBox'].forEach(function(id){
      var el = document.getElementById(id);
      if(el && !seen[id]){ seen[id] = true; slots.push(el); }
    });
    document.querySelectorAll('.ad-container[id]').forEach(function(el){
      if(isSideRail(el) && !seen[el.id]){ seen[el.id] = true; slots.push(el); }
    });
    // Any other sideSticky body present in markup.
    document.querySelectorAll('.sideSticky .sideBody, .sideSticky [id$="Box"]').forEach(function(el){
      var key = el.id || ('sidebody-' + slots.length);
      if(!seen[key]){ seen[key] = true; slots.push(el); }
    });
    return slots;
  }
  // Sponsor wins: a side box holding sponsor content is never touched.
  // Only empty boxes or known placeholder labels are fillable.
  function slotIsFillable(el){
    if(el.getAttribute && el.getAttribute('data-adshuffle')) return false;
    var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if(!text) return true;
    return /^(Sponsored \(side\)|Ad Slot \(side\).*|Sidebar Ad.*|Desktop Rail.*|.*network fill \/ house.*)$/.test(text);
  }

  /* ---------- rendering ---------- */
  function renderHouse(el, slotIndex){
    var c = houseCreativeForSlot(slotIndex);
    if(!c) return false;
    el.innerHTML = '';
    el.setAttribute('data-adshuffle', 'house');
    el.setAttribute('data-house-creative', c.id || '');
    var a = document.createElement('a');
    a.href = c.url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.setAttribute('aria-label', 'House advertisement: ' + c.text);
    a.style.cssText = 'display:flex;flex-direction:column;align-items:center;' +
      'justify-content:center;gap:8px;width:100%;height:100%;min-height:110px;' +
      'padding:14px 10px;box-sizing:border-box;text-align:center;' +
      'color:inherit;text-decoration:none;font:14px/1.45 system-ui,sans-serif;';
    var tag = document.createElement('span');
    tag.textContent = 'House';
    tag.style.cssText = 'font-size:10px;letter-spacing:.12em;text-transform:uppercase;opacity:.65;';
    var body = document.createElement('span');
    body.textContent = c.text;
    a.appendChild(tag);
    a.appendChild(body);
    el.appendChild(a);
    // Side sticky title says House too; close/Hide button is outside
    // the box and is never touched.
    var titleId = el.id === 'sideLeftBox' ? 'sideLeftTitle'
      : el.id === 'sideRightBox' ? 'sideRightTitle' : '';
    if(titleId){
      var t = document.getElementById(titleId);
      if(t) t.textContent = 'House';
    }
    state.filledBy[el.id || ('slot-' + slotIndex)] = 'house';
    return true;
  }

  function zoneForContainer(net, container){
    var id = (container && container.id) || '';
    if(/rail|left|right|vertical/i.test(id)) return net.verticalZoneId || net.zoneId;
    if(/tall|in-content|rectangle/i.test(id)) return net.nativeZoneId || net.zoneId;
    return net.bannerZoneId || net.zoneId;
  }
  function networkReady(key){
    var net = CFG.networks[key];
    return !!(net && net.enabled && state.configNetworkEnabled && net.scriptUrl);
  }
  function loadNetworkScript(key, callback){
    var net = CFG.networks[key];
    if(!networkReady(key)){ callback(false); return; }
    if(state.networkLoaded[key]){ callback(true); return; }
    var s = document.createElement('script');
    s.src = net.scriptUrl;
    s.async = true;
    s.onload = function(){ state.networkLoaded[key] = true; callback(true); };
    s.onerror = function(){ callback(false); };
    document.head.appendChild(s);
  }
  function containerFilled(el){
    // A network fill injects an iframe/img/ins/link or sized content
    // beyond our empty zone placeholder.
    if(el.querySelector('iframe, img, ins, a[href]')) return true;
    var zone = el.querySelector('[data-network-zone]');
    return !!(zone && zone.children && zone.children.length > 0);
  }
  function tryNetwork(key, el, done){
    var net = CFG.networks[key];
    var zoneId = zoneForContainer(net, el);
    if(!networkReady(key) || !zoneId || state.usedNetworks[key]){
      done(false); return; // disabled, unconfigured, or already on a side
    }
    loadNetworkScript(key, function(ok){
      if(!ok){ recordResult(key, false); done(false); return; }
      el.innerHTML = '';
      var div = document.createElement('div');
      div.setAttribute('data-network-zone', zoneId);
      div.setAttribute('data-network-provider', net.provider);
      div.style.width = '100%';
      div.style.minHeight = el.style.minHeight || '110px';
      el.appendChild(div);
      var waited = 0;
      var timer = setInterval(function(){
        waited += 250;
        if(containerFilled(el)){
          clearInterval(timer);
          el.setAttribute('data-adshuffle', key);
          state.usedNetworks[key] = el.id || true;
          state.filledBy[el.id || key] = key;
          recordResult(key, true);
          done(true);
        } else if(waited >= CFG.shuffle.fillTimeoutMs){
          clearInterval(timer);
          recordResult(key, false);
          el.innerHTML = '';
          done(false);
        }
      }, 250);
    });
  }

  function fillSlot(el, slotIndex, startNetwork){
    if(!slotIsFillable(el)){
      state.filledBy[el.id || ('slot-' + slotIndex)] = 'sponsor';
      return;
    }
    var order = orderForSlot(slotIndex, startNetwork);
    tryNetwork(order[0], el, function(okFirst){
      if(okFirst) return;
      tryNetwork(order[1], el, function(okSecond){
        if(okSecond) return;
        // Fail-closed: house fills what the networks did not.
        if(slotIsFillable(el)) renderHouse(el, slotIndex);
      });
    });
  }

  function hookContainers(){
    var slots = collectSlots();
    if(!slots.length) return;
    var startNetwork = pickStartNetwork();
    slots.forEach(function(el, i){ fillSlot(el, i, startNetwork); });
    watchSideBoxes(slots, startNetwork);
  }

  // Inline sponsor rendering can rewrite the side boxes on navigation.
  // If a placeholder comes back, house refills it; if sponsor content
  // appears, it wins and this code leaves it alone.
  var watching = false;
  function watchSideBoxes(slots, startNetwork){
    if(watching || typeof MutationObserver === 'undefined') return;
    var boxes = slots.filter(function(el){
      return el.id === 'sideLeftBox' || el.id === 'sideRightBox';
    });
    if(!boxes.length) return;
    watching = true;
    var pending = false;
    var observer = new MutationObserver(function(){
      if(pending) return;
      pending = true;
      setTimeout(function(){
        pending = false;
        boxes.forEach(function(el){
          var idx = slots.indexOf(el);
          if(el.getAttribute('data-adshuffle') === 'house' &&
             !el.querySelector('a[href]')){
            el.removeAttribute('data-adshuffle');
          }
          if(slotIsFillable(el)){
            // Free this slot's old creative before refilling.
            var old = el.getAttribute('data-house-creative');
            if(old) delete state.usedCreatives[old];
            fillSlot(el, idx, startNetwork);
          }
        });
      }, 50);
    });
    boxes.forEach(function(el){
      observer.observe(el, { childList: true, subtree: true, characterData: true });
    });
  }

  /* ---------- boot ---------- */
  detectGeoTier();
  loadStats();
  state.rotation = (state.rotation + 1) % 2; // rotate starting side per pageview
  saveStats();

  function boot(){
    loadHouseConfig(hookContainers);
  }
  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  console.log('[AdShuffle] v3.0 adsterra<->monetag smart shuffle | Geo Tier:', state.geoTier,
    '| Networks:', NETWORK_KEYS.map(function(k){
      return k + '=' + (networkReady(k) ? 'on' : 'off (signup + written approval + zones pending)');
    }).join(' '),
    '| House fallback: on');

  window.ADMENSION_AD_FALLBACK = {
    state: state,
    config: CFG,
    detectGeoTier: detectGeoTier,
    pickStartNetwork: pickStartNetwork,
    orderForSlot: orderForSlot,
    fillRate: fillRate,
    collectSlots: collectSlots,
    // Back-compat: AdSense is permanently off on ADMENSION.
    checkAdSense: function(){ return false; },
  };
})();
