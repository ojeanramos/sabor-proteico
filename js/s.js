/* Tajokefy — captura de eventos das páginas de vendas. Carregado com async; depende do trecho do <head> (window.__tjk).
   O Pixel da Meta desta página vem do painel (rota /api/c/config, pelo domínio): o mesmo build serve vários domínios. */
(function (w, d) {
  "use strict";
  var RE = /^[A-Za-z0-9]{20}$/;
  var me = d.currentScript;
  var ORIGIN = me && me.src ? new URL(me.src).origin : "https://painel.tajokefy.online";
  var ENDPOINT = ORIGIN + "/api/c";
  var CHECKOUT_HOSTS = ["app.zuptos.com.br", "pay.hotmart.com", "go.hotmart.com", "pay.wiapy.com"];
  var UTM_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
  // Etiqueta do visitante colada no fim do utm_term do checkout da Wiapy ("<posicionamento>tJkV<id>"): o aviso da venda
  // só devolve as UTMs, e o painel tira a etiqueta para achar a visita exata (ideia da Ratoeira Ads; ver sales/json.ts).
  var TAG = "tJkV";
  var TAG_RE = /tJkV[A-Za-z0-9]{20}$/;
  function taggedTerm(term, uid) {
    return String(term || "").replace(TAG_RE, "") + TAG + uid;
  }
  // Pixel ativo nesta página (null = modo sombra: só registra, nada vai para a Meta pelo navegador).
  // A página pode já ter carregado o Pixel no <head> (w.__tjk.pixel, com o eventID do PageView em w.__tjk.pv):
  // assim ele não espera este script nem o painel, e quem sai rápido ainda é contado pela Meta.
  var PIXEL = null;
  // Trocas de checkout deste domínio, vindas do painel: { "app.zuptos.com.br/checkout/abc": "https://..." }.
  var SWAPS = {};
  // Regras extras de "Iniciar checkout" vindas do painel (como na UTMify), para botões que não são link de checkout:
  // [{ type: "text", value: "COMPRAR AGORA" }, { type: "css", value: "btn-comprar" }, { type: "url", value: "meucheckout.com" }].
  var IC_RULES = [];
  // Clone (cópia de uma página com este script) com desvio ligado no painel: o checkout dele vira o da dona da página.
  // CLONE = { tag: domínio do clone, swaps: [{ from: chave, to: link }], any: link para qualquer outro checkout }.
  var CLONE = null;
  var CLONE_TARGETS = {};
  // No clone, checkout destas plataformas também cai no "any" (o copiador pode trocar de plataforma). Só os endereços de
  // checkout: link de ajuda ou área de membros da mesma plataforma não é desviado.
  var CLONE_PLATFORMS = ["pay.kiwify.com.br", "pay.kiwify.app", "pay.cakto.com.br", "checkout.cakto.com.br", "pay.kirvano.com",
    "go.perfectpay.com.br", "checkout.perfectpay.com.br", "payment.ticto.app", "checkout.ticto.app", "sun.eduzz.com", "chk.eduzz.com",
    "ev.braip.com", "payfast.greenn.com.br", "checkout.payt.com.br", "pay.lowify.com.br"];
  function clonePlatform(host) {
    return CLONE_PLATFORMS.indexOf(host) !== -1;
  }
  // Os de cima antes do painel acrescentar os destinos das trocas (para anotar só checkouts de verdade).
  var BASE_CHECKOUT_HOSTS = CHECKOUT_HOSTS.slice();

  // Link de checkout -> chave "host/caminho" (sem protocolo, sem query, sem barra no fim).
  // Chave da troca: domínio + caminho; na Hotmart também o ?off= (a mesma página de checkout tem várias ofertas).
  function swapKey(u) {
    var k = (u.hostname + u.pathname).replace(/\/+$/, "").toLowerCase();
    // Só o código da oferta: página que cola a própria query no fim do link gera "?off=abc?utm_source=…".
    var off = (u.searchParams.get("off") || "").split("?")[0];
    return off ? k + "?off=" + off.toLowerCase() : k;
  }

  function visitorId() {
    var id = w.__tjk && w.__tjk.id;
    if (RE.test(id || "")) return id;
    var m = d.cookie.match(/(?:^|; )_tjk=([A-Za-z0-9]{20})/);
    return m ? m[1] : null;
  }

  function cookie(name) {
    var m = d.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    if (!m) return undefined;
    try { return decodeURIComponent(m[1]); } catch (e) { return undefined; }
  }

  function uuid() {
    if (w.crypto && w.crypto.randomUUID) return w.crypto.randomUUID();
    var b = new Uint8Array(16);
    w.crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }

  // Eventos da Meta e envio de eventos ao servidor foram desativados.
  function pixel() {}
  function send() { return null; }

  // Ajusta um link de checkout:  // Ajusta um link de checkout: aplica a troca do painel (se houver) e garante a etiqueta (src).
  // A troca leva junto os parâmetros do link original (UTMs, src etc.) e mantém os do novo (ex.: ?off= da Hotmart).
  // Devolve true se o link é de checkout.
  function prepareLink(a) {
    var href;
    try { href = new URL(a.href, w.location.href); } catch (err) { return false; }
    if (CLONE && (CHECKOUT_HOSTS.indexOf(href.hostname) !== -1 || clonePlatform(href.hostname))) return prepareCloneLink(a, href);
    if (CHECKOUT_HOSTS.indexOf(href.hostname) === -1) return false;
    // Link que já trocamos (e que ninguém mudou depois) é procurado pelo endereço ORIGINAL: assim a B de um plano
    // que for igual à A de outro (ex.: Premium da B = Upgrade da A) não troca de novo.
    var key = swapKey(href);
    if (a.getAttribute && a.getAttribute("data-tjk-out") === a.href && a.getAttribute("data-tjk-key")) key = a.getAttribute("data-tjk-key");
    var to = SWAPS[key];
    if (to) {
      try {
        var swapped = new URL(to);
        // Leva os parâmetros do link original (UTMs, src…), menos a oferta da Hotmart (?off=), que é a do link novo.
        href.searchParams.forEach(function (v, k) { if (k !== "off" && !swapped.searchParams.has(k)) swapped.searchParams.set(k, v); });
        href = swapped;
      } catch (err) {}
    }
    var uid = visitorId();
    if (uid && href.searchParams.get("src") !== uid) href.searchParams.set("src", uid);
    // Link sem UTMs (página que não copia a própria query para o checkout): leva as da página. Sem elas o checkout da
    // Wiapy (mesmo endereço para todos os produtores) manda as UTMs guardadas de uma compra antiga da pessoa em outro
    // produtor, e a venda cai numa campanha que não é nossa (aqui e na UTMify).
    if (!UTM_PARAMS.some(function (k) { return href.searchParams.has(k); })) {
      var page = new URLSearchParams(w.location.search);
      UTM_PARAMS.forEach(function (k) { var v = page.get(k); if (v) href.searchParams.set(k, v); });
    }
    // Wiapy: o id do visitante vai no fim do utm_term (o checkout não tem campo src). Tira a etiqueta antiga que tenha
    // vindo junto (link compartilhado, outra aba) e põe a deste visitante.
    if (uid && href.hostname === "pay.wiapy.com") {
      var tagged = taggedTerm(href.searchParams.get("utm_term"), uid);
      if (href.searchParams.get("utm_term") !== tagged) href.searchParams.set("utm_term", tagged);
    }
    if (a.href !== href.toString())    if (a.href !== href.toString()) setHref(a, href.toString());
    if (to && a.setAttribute) {
      a.setAttribute("data-tjk-key", key);
      a.setAttribute("data-tjk-out", a.href);
    }
    return true;
  }

  // Troca os links já na tela  // Troca os links já na tela (o link certo aparece até ao segurar o dedo no botão) e os que o React
  // desenhar depois. O clique continua conferindo, como garantia.
  var observing = false;
  function applySwapsNow() {
    var links = d.querySelectorAll("a[href]");
    for (var i = 0; i < links.length; i++) prepareLink(links[i]);
    if (observing || !w.MutationObserver) return;
    observing = true;
    var pending = false;
    new w.MutationObserver(function () {
      if (pending) return;
      pending = true;
      // Agrupa as mudanças da tela num único ajuste.
      setTimeout(function () {
        pending = false;
        var all = d.querySelectorAll("a[href]");
        for (var j = 0; j < all.length; j++) prepareLink(all[j]);
      }, 50);
    }).observe(d.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
  }

  // Clone: troca o checkout do copiador pelo da dona (plano a plano; o resto vai para o "any"). O link novo NÃO leva os
  // parâmetros da página do clone (as UTMs são das campanhas do copiador): leva só a etiqueta do clone, que o painel
  // mostra como campanha "Clone <domínio>" (Hotmart: no xcod, no formato da UTMify; Zuptos/Wiapy: nas UTMs).
  function prepareCloneLink(a, href) {
    var key = swapKey(href);
    var to = CLONE_TARGETS[key] ? href.toString() : SWAPS[key] || CLONE.any;
    if (!to) return true;
    try {
      var out = new URL(to);
      var name = "Clone " + CLONE.tag;
      out.searchParams.set("utm_source", "clone");
      out.searchParams.set("utm_campaign", name);
      if (/hotmart\.com$/.test(out.hostname)) {
        var SEP = "hQwK21wXxR";
        out.searchParams.set("xcod", "clone" + SEP + name + SEP + SEP + SEP);
      }
      if (a.href !== out.toString()) setHref(a, out.toString());
    } catch (err) {}
    return true;
  }

  // Troca o link guardando o original (o inventário de checkouts anota o link da página, não o que nós pusemos).
  // Se a página trocar o link de novo (React), o novo é o original.
  function setHref(a, to) {
    var before = originalHref(a);
    a.href = to;
    if (a.setAttribute) {
      a.setAttribute("data-tjk-orig", before);
      a.setAttribute("data-tjk-done", a.href);
    }
  }
  function originalHref(a) {
    var o = a.getAttribute && a.getAttribute("data-tjk-orig");
    return o && a.getAttribute("data-tjk-done") === a.href ? o : a.href;
  }

  // Inventário dos checkouts da página: link, texto do botão e o preço logo antes dele. Nas páginas da dona diz ao
  // painel qual checkout é cada plano; num clone, quais do copiador trocar por quais dela (desvio automático).
  // Cada link vai uma vez por dia por navegador: os visíveis ao abrir a página e, no clique, os que só aparecem depois
  // (pop-up, botão sem link).
  var PRICE_RE = /(R\$|US\$|U\$|€|\$)\s?\d[\d.,]*/g;
  var LINKS_KEY = "tjk_lk";
  function textOf(el) {
    return String((el && (el.innerText || el.textContent)) || "").replace(/\s+/g, " ").trim();
  }
  function priceNear(el) {
    var own = textOf(el);
    var m = own.match(PRICE_RE);
    if (m) return m[m.length - 1];
    var node = el;
    for (var i = 0; i < 6 && node && node.parentElement; i++) {
      node = node.parentElement;
      var t = textOf(node);
      if (t.length > 3000) break;
      var at = own ? t.indexOf(own) : -1;
      var found = (at > 0 ? t.slice(0, at) : t).match(PRICE_RE);
      if (found) return found[found.length - 1];
    }
    return null;
  }
  function linkEntry(el, raw, pos, click) {
    var u;
    try { u = new URL(raw, w.location.href); } catch (e) { return null; }
    if (u.protocol !== "https:" || (BASE_CHECKOUT_HOSTS.indexOf(u.hostname) === -1 && !clonePlatform(u.hostname))) return null;
    var off = (u.searchParams.get("off") || "").split("?")[0];
    var e2 = { u: u.origin + u.pathname + (off ? "?off=" + encodeURIComponent(off) : ""), t: el ? textOf(el).slice(0, 80) : "", p: el ? priceNear(el) : null };
    if (click) e2.c = true;
    else {
      e2.i = pos;
      if (el && el.getClientRects && !el.getClientRects().length) e2.h = true;
    }
    return e2;
  }
  function reportLinks(list) {
    var seen = {}, now = Date.now(), fresh = [];
    try { seen = JSON.parse(w.localStorage.getItem(LINKS_KEY) || "{}") || {}; } catch (e) {}
    for (var i = 0; i < list.length; i++) {
      if (list[i] && !(now - (seen[list[i].u] || 0) < 86400000)) { fresh.push(list[i]); seen[list[i].u] = now; }
    }
    if (!fresh.length) return;
    try {
      var keys = Object.keys(seen);
      for (var k = 0; k < keys.length; k++) if (now - seen[keys[k]] >= 86400000) delete seen[keys[k]];
      w.localStorage.setItem(LINKS_KEY, JSON.stringify(seen));
    } catch (e) {}
    var body = JSON.stringify({ v: 1, url: w.location.href, t: String(d.title || "").slice(0, 150), l: fresh.slice(0, 20) });
    try {
      if (!w.navigator.sendBeacon(ORIGIN + "/api/c/l", new Blob([body], { type: "text/plain" }))) throw 0;
    } catch (e) {
      try { w.fetch(ORIGIN + "/api/c/l", { method: "POST", body: body, keepalive: true, mode: "no-cors", headers: { "content-type": "text/plain" } }).catch(function () {}); } catch (e2) {}
    }
  }
  function scanLinks() {
    var out = [], have = {}, links = d.querySelectorAll("a[href]");
    for (var i = 0; i < links.length && out.length < 20; i++) {
      var e = linkEntry(links[i], originalHref(links[i]), out.length, false);
      if (!e || have[e.u]) continue;
      have[e.u] = 1;
      out.push(e);
    }
    reportLinks(out);
  }
  // Depois de a página desenhar os botões (React).
  onceSeen(function () { setTimeout(function () { try { scanLinks(); } catch (e) {} }, 4000); });
  // Último botão clicado (para o texto e o preço de um checkout aberto por código).
  var lastTap = null, lastTapAt = 0;
  function reportClick(raw, el) {
    try {
      // No clone, ida para o checkout da dona (já desviado) não é checkout do copiador.
      if (CLONE && CLONE_TARGETS[swapKey(new URL(raw, w.location.href))]) return;
      if (!el && Date.now() - lastTapAt < 3000) el = lastTap;
      reportLinks([linkEntry(el, raw, null, true)]);
    } catch (e) {}
  }

  function setupClone(c) {
    if (CLONE || !c || !c.tag) return;
    CLONE = { tag: String(c.tag), any: null };
    function addTarget(to) {
      try {
        var u = new URL(String(to));
        if (u.protocol !== "https:") return null;
        CLONE_TARGETS[swapKey(u)] = true;
        if (CHECKOUT_HOSTS.indexOf(u.hostname) === -1) CHECKOUT_HOSTS.push(u.hostname);
        return u.toString();
      } catch (e) { return null; }
    }
    for (var i = 0; c.swaps && i < c.swaps.length; i++) {
      var to = addTarget(c.swaps[i].to);
      var fromKey = String(c.swaps[i].from).toLowerCase();
      if (!to) continue;
      SWAPS[fromKey] = to;
      // O checkout do copiador pode ser de outra plataforma (Kiwify, Cakto…): passa a contar como checkout.
      var fromHost = fromKey.split("/")[0];
      if (fromHost && CHECKOUT_HOSTS.indexOf(fromHost) === -1) CHECKOUT_HOSTS.push(fromHost);
    }
    if (c.any) CLONE.any = addTarget(c.any);
    applySwapsNow();
  }

  // Checkout aberto por código, sem link (botão que chama location.href/assign ou window.open, como os do VTurb): o
  // destino passa pelo mesmo ajuste dos links (src, UTMs, etiqueta da Wiapy, troca do painel, desvio do clone) e conta
  // como InitiateCheckout. A Navigation API deixa cancelar a ida e trocar o destino (Chrome/Android; Safari 26.2+); nos
  // navegadores sem ela, só os links e o window.open são ajustados.
  if (w.navigation && w.navigation.addEventListener) {
    w.navigation.addEventListener("navigate", function (e) {
      if (!e.cancelable || e.navigationType === "traverse" || e.navigationType === "reload") return;
      var dest;
      try { dest = new URL(e.destination.url); } catch (err) { return; }
      var a = d.createElement("a");
      a.href = dest.toString();
      reportClick(dest.toString(), null);
      if (!prepareLink(a) || a.href === dest.toString()) return;
      fireCheckout();
      e.preventDefault();
      w.location.assign(a.href);
    });
  }
  var nativeOpen = w.open;
  if (typeof nativeOpen === "function") {
    w.open = function (url) {
      var args = Array.prototype.slice.call(arguments);
      try {
        if (url) {
          var a = d.createElement("a");
          a.href = String(url);
          reportClick(a.href, null);
          if (prepareLink(a)) { args[0] = a.href; fireCheckout(); }
        }
      } catch (err) {}
      return nativeOpen.apply(w, args);
    };
  }

  // Eventos de checkout da Meta desativados.
  function fireCheckout() {}
  // O clique bate com alguma regra de IC  // O clique bate com alguma regra de IC da página? (texto do botão contém / classe ou seletor CSS / link contém)
  function matchesIcRule(target) {
    if (!IC_RULES.length || !target || !target.closest) return false;
    var el = target.closest("a,button,[role=button],input[type=submit],input[type=button],label") || target;
    var text = String(el.innerText || el.value || el.textContent || "").replace(/\s+/g, " ").toUpperCase();
    for (var i = 0; i < IC_RULES.length; i++) {
      var r = IC_RULES[i], v = String((r && r.value) || "").trim();
      if (!v) continue;
      if (r.type === "text" && text.indexOf(v.replace(/\s+/g, " ").toUpperCase()) !== -1) return true;
      if (r.type === "css") {
        // "btn-comprar" vira ".btn-comprar"; seletores completos (".a .b", "#id", "[data-x]") valem como estão.
        var sel = /^[A-Za-z_][\w-]*$/.test(v) ? "." + v : v;
        try { if (target.closest(sel)) return true; } catch (err) {}
      }
      if (r.type === "url") {
        var link = target.closest("a[href]");
        if (link && link.href.indexOf(v) !== -1) {
          // Checkout fora da lista padrão: garante a etiqueta (src) no link, como nos checkouts conhecidos.
          try { var u = new URL(link.href), uid = visitorId(); if (uid && u.searchParams.get("src") !== uid) { u.searchParams.set("src", uid); link.href = u.toString(); } } catch (err) {}
          return true;
        }
      }
    }
    return false;
  }

  function onCheckoutClick(e) {  function onCheckoutClick(e) {
    if (e.type === "auxclick" && e.button !== 1) return;
    if (e.target && e.target.closest) {
      lastTap = e.target.closest("a,button,[role=button],input[type=submit],input[type=button]") || e.target;
      lastTapAt = Date.now();
    }
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (a) reportClick(originalHref(a), a);
    if (a && prepareLink(a)) return fireCheckout();
    if (matchesIcRule(e.target)) fireCheckout();
  }
  d.addEventListener("click", onCheckoutClick, true);
  d.addEventListener("auxclick", onCheckoutClick, true);

  // Páginas que abrem o checkout por código (location.assign), sem link: chamam window.tjkCheckout(url) logo antes
  // de sair. Registra o InitiateCheckout e devolve o link com a etiqueta (src) garantida.
  w.tjkCheckout = function (url) {
    try {
      var a = d.createElement("a");
      a.href = url;
      reportClick(a.href, null);
      if (!prepareLink(a)) return url;
      fireCheckout();
      return a.href;
    } catch (e) {
      return url;
    }
  };
})(window, document);
