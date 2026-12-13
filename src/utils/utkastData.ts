import { getCollection } from "astro:content";

export interface UtkastMeta {
  num: number;
  slug: string;
  title: string;
  shortTitle: string;
  tagline: string;
  whyDynamic: string;
  accent: string;
}

export const UTKAST_LIST: UtkastMeta[] = [
  {
    num: 1,
    slug: "1-nyhetsfront",
    title: "Levende Nyhetspuls",
    shortTitle: "1 · Nyhetspuls",
    tagline: "Kompakt kryssfadende foto-hero med integrert «Siste nytt»-bånd og bred hovedsak rett over folden.",
    whyDynamic: "Kombinerer direkte nyhetsbånd i bunnen av heroen med full hovedsak med ingress over folden og sanntids nedtelling til neste trening.",
    accent: "#0e7490",
  },
  {
    num: 2,
    slug: "2-delt-hero",
    title: "Delt Hero & Nyhetskort",
    shortTitle: "2 · Delt Hero",
    tagline: "Asymmetrisk 50/50-toppseksjon: velkomst for nye skyttere til venstre og klubbens 3 siste nyheter rett i heroen til høyre.",
    whyDynamic: "Tre ekte nyhetsartikler med dato og kategori ligger inne i selve toppseksjonen – umiddelbart synlig på både laptop og mobil uten å scrolle.",
    accent: "#1450a3",
  },
  {
    num: 3,
    slug: "3-standplass",
    title: "Standplass Bento",
    shortTitle: "3 · Standplass",
    tagline: "Presisjonsinspirert mørk bento-mosaikk inspirert av Megalink-skivene og klubblogoen, med interaktivt kategorifilter.",
    whyDynamic: "Dedikert «Aktuelt nå»-flis med pulserende indikator i øverste rad over folden, pluss klikkbart kategorifilter på nyhetsstrømmen under.",
    accent: "#d4a017",
  },
  {
    num: 4,
    slug: "4-klubbpuls",
    title: "Klubbpuls & Aktivitetsportal",
    shortTitle: "4 · Klubbpuls",
    tagline: "Nyhetsstyrt forside uten høy banner – direkte statuslinje for Ankerskogen og interaktiv nyhetsvelger for de 4 siste sakene.",
    whyDynamic: "Fire nyhetsoverskrifter er synlige og klikkbare i en levende forhåndsvisningsmodul helt øverst på siden, med automatisk rullering som pauser ved peker.",
    accent: "#0f766e",
  },
  {
    num: 5,
    slug: "5-nordisk-magasin",
    title: "Nordisk Redaksjonell",
    shortTitle: "5 · Magasin",
    tagline: "Varm skandinavisk magasinlayout med innrammet banefotografi, overlappende hovedsak over folden og «3 steg for nye skyttere».",
    whyDynamic: "Redaksjonelt fremhevet hovedartikkel overlapper toppbildet over folden, fulgt av datostemplet oppslagstavle og tydelig brukerreise.",
    accent: "#854d0e",
  },
];

export function withBasePath(path: string): string {
  const base = import.meta.env.BASE_URL;
  return base + path.replace(/^\//, "");
}

function cleanExcerpt(markdown: string, maxLen = 155): string {
  const plain = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen).replace(/\s+\S*$/, "")}…`;
}

export async function getFrontpageContent() {
  const rawNews = (await getCollection("nyheter")).sort(
    (a, b) => b.data.date.valueOf() - a.data.date.valueOf()
  );

  const news = rawNews.map((post) => {
    const d = post.data.date;
    return {
      id: post.id,
      href: withBasePath(`/nyheter/${post.id}/`),
      title: post.data.title,
      date: d,
      isoDate: d.toISOString().slice(0, 10),
      formattedDate: d.toLocaleDateString("no-NO", {
        day: "numeric",
        month: "long",
        year: "numeric",
      }),
      shortDate: d.toLocaleDateString("no-NO", {
        day: "numeric",
        month: "short",
        year: "numeric",
      }),
      dayNum: d.toLocaleDateString("no-NO", { day: "2-digit" }).replace(/\./g, ""),
      monthShort: d.toLocaleDateString("no-NO", { month: "short" }).replace(".", ""),
      year: String(d.getFullYear()),
      category: post.data.category ?? "Aktuelt",
      categorySlug: (post.data.category ?? "info").toLowerCase(),
      summary: post.data.summary ?? cleanExcerpt(post.body ?? ""),
      image: post.data.image,
      imageFit: post.data.imageFit ?? "cover",
    };
  });

  const now = new Date();
  const allEvents = await getCollection("terminliste");
  const upcomingEvents = allEvents
    .filter((event) => event.data.date.valueOf() >= now.valueOf())
    .sort((a, b) => a.data.date.valueOf() - b.data.date.valueOf())
    .slice(0, 5);

  const recentEvents = [...allEvents]
    .sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf())
    .slice(0, 3);

  const categories = Array.from(new Set(news.map((n) => n.category)));

  return {
    news,
    totalNewsCount: news.length,
    categories,
    upcomingEvents,
    recentEvents,
  };
}
