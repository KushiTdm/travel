// Client public de l'API portfolio NeuraWeb pour les démos à rendez-vous (aucune clé côté navigateur).
// Copié depuis portfolio-backend/rdv-kit/site/rdv.js.
const API = 'https://itrsqfuqzatqxhlorlzc.supabase.co/functions/v1/portfolio';

export function createRdv(tenant) {
  async function req(path, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(`${API}/t/${tenant}/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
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
