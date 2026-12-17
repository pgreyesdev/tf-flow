import { ArrowRight, MapPinned, MessageCircleQuestion } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";

import islandRelief from "@/assets/isla-relieve.webp";
import { loadIncidents } from "@/components/incidents";
import { LiveIsland } from "@/components/live-island";
import { getNetworkDay, getNetworkNow } from "@/lib/api/client";
import { type IslandDay, islandFromDay, islandFromNow } from "@/lib/island";
import { buttonStyles, cx } from "@/lib/ui";

/**
 * La previsión de toda la isla para hoy. Si la API aún no sirve el día entero, se conforma con la
 * hora actual; si tampoco, la portada se queda con la imagen de la isla.
 */
export async function loadIsland(today: string): Promise<IslandDay | undefined> {
  try {
    return islandFromDay(await getNetworkDay(today));
  } catch {
    try {
      return islandFromNow(await getNetworkNow());
    } catch {
      return undefined;
    }
  }
}

async function IslandData({ today, currentHour }: { today: string; currentHour: number }) {
  const [day, incidents] = await Promise.all([loadIsland(today), loadIncidents()]);
  if (!day || day.stations.length === 0) {
    return null;
  }
  return (
    <LiveIsland
      day={day}
      incidents={incidents?.incidents ?? []}
      currentHour={currentHour}
      isToday={day.date === today}
    />
  );
}

/**
 * Portada: Tenerife en relieve a pantalla completa, con las carreteras encendidas según el tráfico
 * previsto. El título va encima y el panel de la hora abajo.
 */
export function IslandHero({ today, currentHour }: { today: string; currentHour: number }) {
  return (
    <section
      aria-labelledby="hero-title"
      className="relative isolate h-[calc(100svh-8rem)] min-h-[32rem] overflow-hidden sm:h-[calc(100svh-4.5rem)] sm:min-h-[40rem]"
    >
      {/* Mientras llega la previsión (o si el navegador no dibuja 3D), la isla en imagen. */}
      <Image
        src={islandRelief}
        alt=""
        priority
        loading="eager"
        sizes="100vw"
        className="absolute inset-0 -z-10 size-full scale-110 object-cover object-[50%_60%] opacity-30 saturate-50"
      />
      <div aria-hidden="true" className="hero-scrim pointer-events-none absolute inset-0 z-10" />

      <Suspense fallback={null}>
        <IslandData today={today} currentHour={currentHour} />
      </Suspense>

      <div className="pointer-events-none relative z-10 mx-auto max-w-6xl px-4 pt-6 sm:px-6 sm:pt-12">
        <div className="max-w-xl">
          <p className="inline-flex animate-rise items-center gap-2 rounded-full border border-glass-line bg-night/50 px-3 py-1 text-xs font-bold tracking-widest text-accent uppercase backdrop-blur-md sm:text-sm">
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-low opacity-75 motion-reduce:animate-none" />
              <span className="relative inline-flex size-2 rounded-full bg-low" />
            </span>
            Tenerife, hora a hora
          </p>
          <h1
            id="hero-title"
            className="stagger-1 mt-4 animate-rise font-display text-[2.4rem] leading-[0.95] font-bold tracking-tight sm:text-6xl lg:text-7xl"
          >
            Mira el atasco{" "}
            <span className="text-glow bg-linear-to-r from-accent via-white to-high bg-clip-text text-transparent">
              antes de que exista
            </span>
          </h1>
          <p className="stagger-2 mt-4 hidden max-w-md animate-rise text-lg text-ink-soft sm:block">
            Cada carretera se enciende con el tráfico que predice el modelo de TF-FLOW. Mueve la
            hora y mira cómo se forma el atasco a lo largo del día.
          </p>
          <div className="stagger-3 pointer-events-auto mt-5 flex animate-rise flex-wrap gap-2.5">
            <Link href="/prediccion" className={cx(buttonStyles.primary, "group")}>
              <MapPinned aria-hidden="true" className="size-5" />
              Elegir mi tramo
              <ArrowRight
                aria-hidden="true"
                className="size-5 transition-transform duration-300 group-hover:translate-x-1"
              />
            </Link>
            <Link
              href="/asistente"
              className={cx(buttonStyles.secondary, "bg-night/40 max-sm:hidden")}
            >
              <MessageCircleQuestion aria-hidden="true" className="size-5" />
              Preguntar al asistente
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
