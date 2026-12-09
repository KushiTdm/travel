// Client public de l'API portfolio NeuraWeb pour les démos à rendez-vous (aucune clé côté navigateur).
// Copié depuis portfolio-backend/rdv-kit/site/rdv.js.
const API = 'https://itrsqfuqzatqxhlorlzc.supabase.co/functions/v1/portfolio';

// Espace d'essai : copie temporaire de la démo créée depuis demo.neuraweb.fr (?nw=<modèle>--<8 car.>).
// Gardée pour l'onglet (sessionStorage) ; expirée, on revient à la démo publique.
const NW_KEY = 'nw-instance';
const NW_RE = /^[a-z0-9-]{2,30}--[a-z0-9]{8}$/;
function trialSlug() {
  if (typeof window === 'undefined') return null;
  try {
    const q = new URLSearchParams(window.location.search).get('nw');
    if (q && NW_RE.test(q)) sessionStorage.setItem(NW_KEY, q);
    const s = sessionStorage.getItem(NW_KEY);
    return s && NW_RE.test(s) ? s : null;
  } catch { return null; }
}
function trialBanner(slug) {
  if (typeof document === 'undefined' || !document.body) return;
  let el = document.getElementById('nw-trial');
  if (!slug) { el?.remove(); return; }
  if (el) return;
  el = document.createElement('a');
  el.id = 'nw-trial';
  el.href = `/admin/essai?i=${slug}`;
  el.textContent = 'Espace d’essai · vos demandes arrivent dans votre espace de gestion →';
  Object.assign(el.style, {
    position: 'fixed', left: '12px', bottom: '12px', zIndex: '2147483000', maxWidth: 'calc(100vw - 24px)',
    background: '#0e0a38', color: '#fff', font: '500 12px/1.35 system-ui, -apple-system, sans-serif',
    padding: '9px 14px', borderRadius: '999px', boxShadow: '0 6px 22px rgba(0,0,0,.28)', textDecoration: 'none',
  });
  document.body.appendChild(el);
}
if (typeof window !== 'undefined') {
  const show = () => trialBanner(trialSlug());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true });
  else show();
}

export function createRdv(tenant) {
  async function req(path, body, retried) {
    const trial = trialSlug();
    const slug = trial && trial.startsWith(`${tenant}--`) ? trial : tenant;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(`${API}/t/${slug}/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      // Espace d'essai expiré : retour à la démo publique
      if (res.status === 404 && data.error === 'tenant' && slug !== tenant && !retried) {
        try { sessionStorage.removeItem(NW_KEY); } catch { /* navigation privée */ }
        trialBanner(null);
        return req(path, body, true);
      }
      if (!res.ok) throw Object.assign(new Error(data.error || 'server'), { code: data.error || 'server', status: res.status });
      return data;
    } finally { clearTimeout(timer); }
  }
  return {
    // Prestations actives (prix et textes modifiés depuis l'admin)
    services: async lang => (await req(`catalog?lang=${lang || 'fr'}`)).items.filter(i => i.duration_min),
    // Créneaux d'un jour : [{ time: 'HH:MM', free: bool }] (vide si jour fermé)
    slots: async (item, date) => { const d = await req(`slots?item=${encodeURIComponent(item)}&date=${date}`); return Array.isArray(d) ? d : d.slots || []; },
    // Réservation : { item, date, time, name, email, phone?, notes?, locale? } -> { reference, unit, total }
    book: b => req('bookings', { guests: 1, ...b }),
    // Boutique : produits avec stock ({ slug, price, stock })
    products: async lang => (await req(`catalog?lang=${lang || 'fr'}`)).items.filter(i => i.kind === 'product'),
    // Commande avec paiement SIMULÉ : { lines:[{item,qty,variant?}], name, email, phone?, address?, payment:'ok'|'refused', locale? }
    order: b => req('orders', b),
    // Voyages : départs à venir d'un circuit, prix des circuits, demande de réservation
    departures: async item => { const d = await req(`departures${item ? `?item=${encodeURIComponent(item)}` : ''}`); return Array.isArray(d) ? d : []; },
    catalog: async lang => (await req(`catalog?lang=${lang || 'fr'}`)).items,
    bookTour: b => req('tour-bookings', b),
    // Demande libre (contact)
    lead: b => req('leads', b),
  };
}

export const rdvError = (e, lang = 'fr') => {
  const m = {
    fr: { slot_slot_taken: 'Ce créneau vient d’être pris. Choisissez-en un autre.', bad_email: 'Adresse e-mail invalide.', rate_limited: 'Trop de demandes. Réessayez plus tard.', default: 'Envoi impossible. Réessayez.' },
    en: { slot_slot_taken: 'This time was just taken. Please pick another.', bad_email: 'Invalid email address.', rate_limited: 'Too many requests. Try again later.', default: 'Could not send. Please try again.' },
  }[lang] || {};
  return m[e?.code] || m.default;
};
