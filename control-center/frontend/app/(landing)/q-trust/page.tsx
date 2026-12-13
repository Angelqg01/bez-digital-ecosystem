import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Q-Trust · BeZhas',
  description: 'Preparación poscuántica para empresas: qué está disponible y qué sigue en desarrollo.',
};

// El contenido es la landing estática de marketing/landing-clientes, copiada a public/q-trust-web
// con scripts/sync-qtrust-landing.sh: no editar esas copias a mano.
export default function QTrustPage() {
  return (
    <iframe
      src="/q-trust-web/index.html"
      title="BeZhas Q-Trust"
      className="-mx-4 -mt-8 -mb-12 block h-[calc(100vh-4rem)] w-[calc(100%+2rem)] max-w-none border-0 sm:-mx-6 sm:w-[calc(100%+3rem)] lg:-mx-8 lg:w-[calc(100%+4rem)]"
    />
  );
}
