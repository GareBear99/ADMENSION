/**
 * ADMENSION sourced-network waterfall v2.0 (path B, 2026-12-07)
 *
 * ADMENSION runs ONLY a sourced ad network that permits the creator
 * revenue-share model (Adsterra first, written manager approval required
 * before code goes live; AdMaven fallback) plus direct 72-hour sponsors.
 * Google AdSense NEVER runs on ADMENSION — AdSense lives on the separate
 * TizWildin Entertainment HUB. Anchors must never swap to AdSense.
 *
 * Direct sponsor wins the anchor; network fills gaps only when no
 * sponsor is active (see src/ads-config.js sponsorFallback).
 *
 * SETUP: after written approval, paste zone script URL + zone IDs below
 * and set enabled: true. Until then this file renders nothing.
 */
(function(){
  'use strict';

  var CFG = {
    // Sourced network config — FILL IN AFTER WRITTEN APPROVAL
    network: {
      enabled: false,       // Set true only after written manager approval
      provider: 'adsterra', // 'adsterra' (starter) or 'admaven' (fallback)
      scriptUrl: '',        // Zone script URL from the network dashboard
      zoneId: '',           // Default zone/placement ID
      bannerZoneId: '',     // Banner zone for anchor ads (728x90)
      nativeZoneId: '',     // Native zone for in-content
      verticalZoneId: '',   // Vertical zone for side anchors (160x600/300x600)
    },

    // Every geo routes to the sourced network. No AdSense route exists.
    tierRouting: { 1: 'sourced-network', 2: 'sourced-network', 3: 'sourced-network' },
    checkInterval: 500,
  };

  var state = { geoTier: 2, networkLoaded: false, fillAttempts: {} };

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

  function loadNetworkScript(callback){
    if(!CFG.network.enabled || !CFG.network.scriptUrl){
      if(callback) callback(false);
      return;
    }
    if(state.networkLoaded){ if(callback) callback(true); return; }
    var s = document.createElement('script');
    s.src = CFG.network.scriptUrl;
    s.async = true;
    s.onload = function(){ state.networkLoaded = true; if(callback) callback(true); };
    s.onerror = function(){ if(callback) callback(false); };
    document.head.appendChild(s);
  }

  function zoneForContainer(container){
    var id = (container && container.id) || '';
    if(/-rail|-left|-right|-vertical/.test(id)) return CFG.network.verticalZoneId || CFG.network.zoneId;
    if(/-tall|-in-content|-rectangle/.test(id)) return CFG.network.nativeZoneId || CFG.network.zoneId;
    return CFG.network.bannerZoneId || CFG.network.zoneId;
  }

  function renderNetworkAd(container){
    var zoneId = zoneForContainer(container);
    if(!container || !zoneId) return false;
    container.innerHTML = '';
    var div = document.createElement('div');
    div.setAttribute('data-network-zone', zoneId);
    div.setAttribute('data-network-provider', CFG.network.provider);
    div.style.width = '100%';
    div.style.minHeight = container.style.minHeight || '90px';
    container.appendChild(div);
    return true;
  }

  function waterfallFill(container){
    if(!CFG.network.enabled || !container) return;
    loadNetworkScript(function(ok){ if(ok) renderNetworkAd(container); });
  }

  function hookContainers(){
    document.querySelectorAll('.ad-container[id]').forEach(function(c){
      waterfallFill(c);
    });
  }

  detectGeoTier();
  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', hookContainers);
  } else {
    hookContainers();
  }

  console.log('[AdWaterfall] v2.0 sourced-network only | Geo Tier:', state.geoTier,
    '| Network:', CFG.network.enabled ? CFG.network.provider : 'not configured (written approval + zones pending)');

  window.ADMENSION_AD_FALLBACK = {
    state: state,
    config: CFG,
    detectGeoTier: detectGeoTier,
    // Back-compat: AdSense is permanently off on ADMENSION.
    checkAdSense: function(){ return false; },
  };
})();
