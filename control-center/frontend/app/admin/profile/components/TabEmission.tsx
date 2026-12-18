'use client';

/**
 * Emisión BEZ — BEZEmissionController en el panel SuperAdmin.
 *
 * Ver: topes aprobados frente a los del contrato, cupo usado de la ventana y acumulado, operaciones
 * anunciadas (emisión, migración, cambio de guardián), guardián y su POL, y el registro de acciones.
 *
 * Controlar:
 *   · Como guardián (firma la clave KMS desde la API): pausar el token y vetar una emisión o migración.
 *     Basta un SuperAdmin con motivo: solo protegen.
 *   · Como Safe: reanudar, anunciar o ejecutar una emisión, cambiar de guardián o sacar la propiedad.
 *     Aquí solo se prepara la transacción; la firman las propietarias del Safe en su interfaz.
 */

import { useCallback, useEffect, useState } from 'react';
import { Coins, ShieldAlert, ShieldCheck, PauseCircle, Ban, FileCode2, Loader2, RefreshCw, XCircle, CheckCircle2, Copy, ExternalLink } from 'lucide-react';
import { api, ApiError } from '@/lib/api';

type Aviso = { severidad: 'critica' | 'alta' | 'media' | 'info'; codigo: string; detalle: string };
type Pendiente = { id: number; tipo: string; destino: string; cantidad: string; ejecutableDesde: number; caducaEn: number; estado: string };
type Controlador = {
    direccion: string; admin: string; guardian: string; activo: boolean;
    windowCap: string; lifetimeCap: string; mintDelay: number; migrationDelay: number;
    totalEmitido: string; restanteAcumulado: string;
    ventana: { numero: number; inicio: number; fin: number; emitido: string | null; restante: string | null };
    pendientes: Pendiente[];
};
type Estado = {
    bloque: number; desplegado: boolean;
    token: { direccion: string; owner: string | null; pausado: boolean | null; oferta: string | null };
    controlador: Controlador | null;
};
type Resumen = {
    estado: Estado; avisos: Aviso[];
    guardian: { esperado: string | null; kmsConfigurado: boolean; prohibido: boolean; pol: string | null; sinGas?: boolean };
    topesAprobados: { windowCapWei: string; lifetimeCapWei: string; mintDelayS: number; migrationDelayS: number };
    puedeFirmar: boolean;
};
type Accion = { id: string; accion: string; operacion_id: number | null; motivo: string; actor: string; estado: string; tx_hash: string | null; error: string | null; created_at: string };
type Calldata = { safe: string; transaccion: { to: string; value: string; data: string }; descripcion: string; aviso: string };

const POLYGONSCAN = 'https://polygonscan.com';
const ESTILO: Record<Aviso['severidad'], string> = {
    critica: 'border-red-800 bg-red-950/50 text-red-300',
    alta: 'border-amber-800 bg-amber-950/40 text-amber-300',
    media: 'border-yellow-900 bg-yellow-950/30 text-yellow-200',
    info: 'border-sky-900 bg-sky-950/40 text-sky-300',
};
const ACCIONES_SAFE = [
    { id: 'reanudar', label: 'Reanudar el token', campos: [] as string[] },
    { id: 'anunciar_emision', label: 'Anunciar una emisión', campos: ['destino', 'cantidadBez'] },
    { id: 'ejecutar', label: 'Ejecutar una operación lista', campos: ['id'] },
    { id: 'cancelar', label: 'Cancelar cualquier operación', campos: ['id'] },
    { id: 'anunciar_guardian', label: 'Cambiar de guardián', campos: ['destino'] },
    { id: 'anunciar_migracion', label: 'Sacar la propiedad (levanta los topes)', campos: ['destino'] },
];

const bez = (wei: string | null | undefined) => {
    if (wei == null) return '—';
    const entero = BigInt(wei) / 10n ** 18n;
    return `${entero.toLocaleString('es-ES')} BEZ`;
};
const pct = (a: string | null | undefined, b: string) => (a == null || BigInt(b) === 0n ? 0 : Number((BigInt(a) * 1000n) / BigInt(b)) / 10);
const fecha = (s: number) => new Date(s * 1000).toLocaleString('es-ES');
const corto = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');

function mensajeError(e: unknown) {
    if (e instanceof ApiError) {
        const d = e.data as { error?: string; code?: string } | undefined;
        return d?.error ? `${d.error}${d.code ? ` (${d.code})` : ''}` : e.message;
    }
    return e instanceof Error ? e.message : String(e);
}

function Barra({ valor }: { valor: number }) {
    const color = valor >= 80 ? 'bg-red-500' : valor >= 50 ? 'bg-amber-400' : 'bg-emerald-500';
    return <div className="h-2 bg-white/10"><div className={`h-2 ${color}`} style={{ width: `${Math.min(100, valor)}%` }} /></div>;
}

export default function TabEmission() {
    const [r, setR] = useState<Resumen | null>(null);
    const [acciones, setAcciones] = useState<Accion[]>([]);
    const [cargando, setCargando] = useState(true);
    const [ocupado, setOcupado] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [ok, setOk] = useState<string | null>(null);
    const [motivo, setMotivo] = useState('');
    const [safeForm, setSafeForm] = useState({ accion: 'reanudar', destino: '', cantidadBez: '', id: '', motivo: '' });
    const [calldata, setCalldata] = useState<Calldata | null>(null);

    const cargar = useCallback(async () => {
        setCargando(true);
        setError(null);
        try {
            setR(await api.get<Resumen>('/admin-emission'));
            const a = await api.get<{ acciones: Accion[] }>('/admin-emission/acciones').catch(() => ({ acciones: [] }));
            setAcciones(a.acciones);
        } catch (e) {
            setError(mensajeError(e));
        } finally {
            setCargando(false);
        }
    }, []);

    useEffect(() => { cargar(); }, [cargar]);

    async function guardian(tipo: 'pausar' | 'cancelar', id?: number) {
        const texto = tipo === 'pausar'
            ? 'Vas a PAUSAR el BEZ: nadie podrá transferirlo hasta que el Safe lo reanude. ¿Seguro?'
            : `Vas a vetar la operación ${id}. ¿Seguro?`;
        if (motivo.trim().length < 10) { setError('Escribe el motivo (10 caracteres como mínimo) antes de actuar como guardián.'); return; }
        if (!window.confirm(texto)) return;
        setOcupado(tipo + (id ?? ''));
        setError(null); setOk(null);
        try {
            const res = await api.post<{ txHash: string; estado: string }>(`/admin-emission/${tipo}`, tipo === 'pausar' ? { motivo } : { id, motivo });
            setOk(`Transacción ${res.estado}: ${res.txHash}`);
            setMotivo('');
            await cargar();
        } catch (e) {
            setError(mensajeError(e));
        } finally {
            setOcupado(null);
        }
    }

    async function prepararSafe() {
        setOcupado('safe'); setError(null); setCalldata(null);
        try {
            const body: Record<string, unknown> = { accion: safeForm.accion, motivo: safeForm.motivo };
            if (safeForm.destino) body.destino = safeForm.destino;
            if (safeForm.cantidadBez) body.cantidadBez = safeForm.cantidadBez;
            if (safeForm.id) body.id = Number(safeForm.id);
            setCalldata(await api.post<Calldata>('/admin-emission/calldata-safe', body));
            await cargar();
        } catch (e) {
            setError(mensajeError(e));
        } finally {
            setOcupado(null);
        }
    }

    if (cargando && !r) return <div className="flex justify-center py-10"><Loader2 className="animate-spin text-[#0d33f2]" /></div>;

    const e = r?.estado;
    const c = e?.controlador ?? null;
    const criticos = (r?.avisos ?? []).some((a) => a.severidad === 'critica');
    const campos = ACCIONES_SAFE.find((a) => a.id === safeForm.accion)?.campos ?? [];

    return (
        <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <h2 className="text-3xl font-black italic tracking-tighter uppercase mb-2">Emisión BEZ</h2>
                    <p className="text-gray-400 text-sm max-w-2xl">
                        BEZEmissionController: topes, operaciones anunciadas y guardián. El guardián pausa y veta desde aquí;
                        todo lo demás lo firma el Safe con la transacción que se prepara abajo.
                    </p>
                </div>
                <button onClick={cargar} className="text-gray-400 hover:text-white p-2" aria-label="Recargar"><RefreshCw size={18} className={cargando ? 'animate-spin' : ''} /></button>
            </div>

            {error && <div className="border border-red-800 bg-red-950/60 text-red-300 px-4 py-3 text-sm flex gap-2"><XCircle size={16} className="shrink-0 mt-0.5" />{error}</div>}
            {ok && <div className="border border-emerald-800 bg-emerald-950/60 text-emerald-300 px-4 py-3 text-sm flex gap-2 break-all"><CheckCircle2 size={16} className="shrink-0 mt-0.5" />{ok}</div>}

            {r && (
                <div className="space-y-2">
                    <div className="flex items-center gap-2 text-xs uppercase tracking-widest text-gray-400">
                        {criticos ? <ShieldAlert size={14} className="text-red-400" /> : <ShieldCheck size={14} className="text-emerald-400" />}
                        Avisos · bloque {e?.bloque}
                    </div>
                    {r.avisos.length === 0 && <div className="border border-emerald-900 bg-emerald-950/30 text-emerald-300 px-4 py-2 text-sm">Todo como se aprobó.</div>}
                    {r.avisos.map((a, i) => (
                        <div key={i} className={`border px-4 py-2 text-sm ${ESTILO[a.severidad]}`}>
                            <span className="font-mono text-[11px] mr-2">{a.codigo}</span>{a.detalle}
                        </div>
                    ))}
                </div>
            )}

            {r && (
                <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
                    <div className="bg-white/5 border border-white/10 p-6 space-y-3">
                        <div className="flex items-center gap-3 text-[#0d33f2]"><Coins size={22} /><h3 className="font-bold tracking-widest uppercase text-white text-sm">Token</h3></div>
                        <p className="text-sm">Oferta: <span className="font-mono">{bez(e?.token.oferta)}</span></p>
                        <p className="text-sm">Owner: <span className="font-mono">{corto(e?.token.owner)}</span> {c?.activo ? <span className="text-emerald-400 text-xs">(controlador)</span> : <span className="text-amber-400 text-xs">(no es el controlador: emisión sin tope)</span>}</p>
                        <p className="text-sm">Estado: {e?.token.pausado ? <span className="text-red-400 font-bold">EN PAUSA</span> : <span className="text-emerald-400">operativo</span>}</p>
                    </div>

                    <div className="bg-white/5 border border-white/10 p-6 space-y-3">
                        <h3 className="font-bold tracking-widest uppercase text-white text-sm">Topes</h3>
                        {!e?.desplegado && <p className="text-sm text-amber-300">Controlador sin desplegar. Topes aprobados: {bez(r.topesAprobados.windowCapWei)} por 30 días, {bez(r.topesAprobados.lifetimeCapWei)} acumulados, {r.topesAprobados.mintDelayS / 3600} h de retardo, {r.topesAprobados.migrationDelayS / 86400} días para sacar la propiedad.</p>}
                        {c && (
                            <>
                                <div className="text-sm">Ventana {c.ventana.numero} (hasta {fecha(c.ventana.fin)}): {bez(c.ventana.emitido)} de {bez(c.windowCap)}</div>
                                <Barra valor={pct(c.ventana.emitido, c.windowCap)} />
                                <div className="text-sm">Acumulado: {bez(c.totalEmitido)} de {bez(c.lifetimeCap)}</div>
                                <Barra valor={pct(c.totalEmitido, c.lifetimeCap)} />
                                <p className="text-[11px] text-gray-500">Retardo de emisión {c.mintDelay / 3600} h · salida de la propiedad {c.migrationDelay / 86400} días</p>
                                <a className="text-[11px] text-gray-400 hover:text-white inline-flex items-center gap-1" href={`${POLYGONSCAN}/address/${c.direccion}`} target="_blank" rel="noreferrer">{c.direccion}<ExternalLink size={12} /></a>
                            </>
                        )}
                    </div>

                    <div className="bg-white/5 border border-white/10 p-6 space-y-3">
                        <h3 className="font-bold tracking-widest uppercase text-white text-sm">Guardián</h3>
                        <p className="text-sm">Esperado: <span className="font-mono">{corto(r.guardian.esperado)}</span>{c && <> · en cadena: <span className="font-mono">{corto(c.guardian)}</span></>}</p>
                        <p className="text-sm">Clave: Cloud KMS (HSM) {r.guardian.kmsConfigurado ? <span className="text-emerald-400">configurada</span> : <span className="text-amber-400">sin configurar</span>}</p>
                        <p className="text-sm">POL para gas: {r.guardian.pol ?? '—'} {r.guardian.sinGas && <span className="text-red-400">(insuficiente)</span>}</p>
                        <textarea value={motivo} onChange={(ev) => setMotivo(ev.target.value)} placeholder="Motivo (obligatorio, queda registrado)" className="w-full bg-black/40 border border-white/10 p-2 text-sm" rows={2} />
                        <button disabled={!r.puedeFirmar || !c || e?.token.pausado === true || ocupado !== null} onClick={() => guardian('pausar')}
                            className="w-full border border-red-700 text-red-300 hover:bg-red-950 disabled:opacity-40 px-3 py-2 text-xs uppercase tracking-widest inline-flex items-center justify-center gap-2">
                            {ocupado === 'pausar' ? <Loader2 size={14} className="animate-spin" /> : <PauseCircle size={14} />} Pausar el token
                        </button>
                    </div>
                </div>
            )}

            {c && (
                <div className="bg-white/5 border border-white/10 p-6 space-y-3">
                    <h3 className="font-bold tracking-widest uppercase text-white text-sm">Operaciones anunciadas</h3>
                    {c.pendientes.length === 0 && <p className="text-sm text-gray-400">Ninguna.</p>}
                    {c.pendientes.map((p) => (
                        <div key={p.id} className="flex flex-wrap items-center gap-3 border border-white/10 p-3 text-sm">
                            <span className="font-mono">#{p.id}</span>
                            <span className="uppercase text-xs tracking-widest">{p.tipo.replace('_', ' ')}</span>
                            {p.tipo === 'emision' && <span className="font-mono">{bez(p.cantidad)}</span>}
                            <span className="font-mono">→ {corto(p.destino)}</span>
                            <span className="text-gray-400">ejecutable desde {fecha(p.ejecutableDesde)} · {p.estado}</span>
                            {p.tipo !== 'cambio_guardian' && p.estado !== 'caducada' && (
                                <button disabled={!r?.puedeFirmar || ocupado !== null} onClick={() => guardian('cancelar', p.id)}
                                    className="ml-auto border border-amber-700 text-amber-300 hover:bg-amber-950 disabled:opacity-40 px-3 py-1 text-xs uppercase tracking-widest inline-flex items-center gap-2">
                                    {ocupado === `cancelar${p.id}` ? <Loader2 size={12} className="animate-spin" /> : <Ban size={12} />} Vetar
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {c && (
                <div className="bg-white/5 border border-white/10 p-6 space-y-3">
                    <div className="flex items-center gap-2"><FileCode2 size={18} className="text-[#0d33f2]" /><h3 className="font-bold tracking-widest uppercase text-white text-sm">Transacción para el Safe</h3></div>
                    <p className="text-[12px] text-gray-400">La API no firma como Safe: prepara la transacción y la registra. Se firma en la interfaz del Safe.</p>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                        <select value={safeForm.accion} onChange={(ev) => setSafeForm({ ...safeForm, accion: ev.target.value })} className="bg-black/40 border border-white/10 p-2 text-sm">
                            {ACCIONES_SAFE.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                        </select>
                        {campos.includes('destino') && <input value={safeForm.destino} onChange={(ev) => setSafeForm({ ...safeForm, destino: ev.target.value })} placeholder="Dirección 0x…" className="bg-black/40 border border-white/10 p-2 text-sm font-mono" />}
                        {campos.includes('cantidadBez') && <input value={safeForm.cantidadBez} onChange={(ev) => setSafeForm({ ...safeForm, cantidadBez: ev.target.value.replace(/\D/g, '') })} placeholder="BEZ (enteros)" className="bg-black/40 border border-white/10 p-2 text-sm font-mono" />}
                        {campos.includes('id') && <input value={safeForm.id} onChange={(ev) => setSafeForm({ ...safeForm, id: ev.target.value.replace(/\D/g, '') })} placeholder="Nº de operación" className="bg-black/40 border border-white/10 p-2 text-sm font-mono" />}
                    </div>
                    <input value={safeForm.motivo} onChange={(ev) => setSafeForm({ ...safeForm, motivo: ev.target.value })} placeholder="Motivo (obligatorio)" className="w-full bg-black/40 border border-white/10 p-2 text-sm" />
                    <button disabled={ocupado !== null} onClick={prepararSafe} className="border border-[#0d33f2] text-white hover:bg-[#0d33f2]/30 disabled:opacity-40 px-3 py-2 text-xs uppercase tracking-widest">
                        {ocupado === 'safe' ? <Loader2 size={14} className="animate-spin" /> : 'Preparar'}
                    </button>
                    {calldata && (
                        <div className="border border-white/10 bg-black/40 p-3 space-y-1 text-sm">
                            <p>{calldata.descripcion}</p>
                            <p className="font-mono text-[11px] break-all">to: {calldata.transaccion.to} · value: 0</p>
                            <p className="font-mono text-[11px] break-all">data: {calldata.transaccion.data}</p>
                            <button onClick={() => navigator.clipboard.writeText(calldata.transaccion.data)} className="text-xs text-gray-400 hover:text-white inline-flex items-center gap-1"><Copy size={12} /> Copiar data</button>
                            <p className="text-[11px] text-amber-300">{calldata.aviso}</p>
                        </div>
                    )}
                </div>
            )}

            <div className="bg-white/5 border border-white/10 p-6 space-y-2">
                <h3 className="font-bold tracking-widest uppercase text-white text-sm">Registro</h3>
                {acciones.length === 0 && <p className="text-sm text-gray-400">Sin acciones registradas.</p>}
                {acciones.map((a) => (
                    <div key={a.id} className="grid grid-cols-12 gap-2 text-[12px] border-b border-white/5 py-1">
                        <span className="col-span-2 text-gray-400">{new Date(a.created_at).toLocaleString('es-ES')}</span>
                        <span className="col-span-2 uppercase">{a.accion}{a.operacion_id ? ` #${a.operacion_id}` : ''}</span>
                        <span className="col-span-1">{a.estado}</span>
                        <span className="col-span-2">{a.actor}</span>
                        <span className="col-span-3 text-gray-300">{a.motivo}</span>
                        <span className="col-span-2 font-mono">{a.tx_hash ? <a href={`${POLYGONSCAN}/tx/${a.tx_hash}`} target="_blank" rel="noreferrer" className="hover:text-white">{corto(a.tx_hash)}</a> : (a.error ?? '')}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}
