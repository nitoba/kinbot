export type Locale = 'en' | 'pt-BR';

export type Scene = 'brief' | 'helpers' | 'approval' | 'room' | 'cards' | 'phone' | 'sleep';

export interface Beat {
  scene: Scene;
  time: string;
  who: string;
  title: string;
  body: string;
  /** Shorter body used by the phone layout. */
  bodyShort: string;
  chips: string[];
  brief?: {
    sender: string;
    tag: string;
    time: string;
    lead: string;
    items: string[];
    memory: string;
  };
  approval?: {
    cardTitle: string;
    cardTime: string;
    details: { key: string; value: string }[];
    why: string;
    approve: string;
    approveKey: string;
    decline: string;
    declineKey: string;
    tip: string;
    idleBubble: string;
    needsYouLabel: string;
    needsTitle: string;
    needsCount: string;
    needsItem: string;
    needsMeta: string;
    needsQuiet: string[];
    needsNote: string;
    approvedTitle: string;
    approvedSub: string;
    declinedTitle: string;
    declinedSub: string;
    reset: string;
  };
  room?: {
    mapLabel: string;
    roomAlt: string;
    mapAlt: string;
  };
  /** A real screenshot of the app, for the beats that show one (helpers, cards). */
  shot?: {
    alt: string;
  };
  phone?: {
    date: string;
    clock: string;
    app: string;
    time: string;
    body: string;
    replies: string[];
    sent: string;
    pwaTitle: string;
    pwaBody: string;
  };
  sleep?: {
    next: string;
    vault: string;
  };
}

export type AppTab = 'home' | 'chat' | 'dictation' | 'phone';

export type NewsItem = 'dictation' | 'composer' | 'portuguese' | 'account' | 'isolation' | 'keys';

export interface Power {
  icon: 'brain' | 'clock' | 'lock' | 'plug' | 'hand';
  title: string;
  body: string;
  mood: string;
}

export interface Dictionary {
  meta: {
    title: string;
    description: string;
    ogAlt: string;
  };
  nav: {
    what: string;
    crew: string;
    open: string;
    install: string;
    faq: string;
    star: string;
    live: string;
    menu: string;
    close: string;
    theme: string;
  };
  hero: {
    live: string;
    /** The pill beside the live one: what is new in this version, linking to its section. */
    news: { tag: string; text: string; textPhone: string };
    headline: string[];
    sub: string;
    note: string;
    livePhone: string;
    subPhone: string;
    notePhone: string;
    tapToSee: string;
    poke: string;
    hey: string;
    tooMuch: string;
    crew: {
      atlas: string;
      lia: string;
      dev: string;
      nina: string;
    };
    mobile: {
      box: string;
      copyLink: string;
      show: string;
      hide: string;
      copied: string;
    };
  };
  common: {
    copy: string;
    copied: string;
    copyFailed: string;
    copyHint: string;
    installCommand: string;
    close: string;
    skip: string;
  };
  day: {
    eyebrow: string;
    title: string;
    sub: string;
    stops: string[];
    clockNote: string;
    clockEvents: string[];
    beats: Beat[];
  };
  crew: {
    eyebrow: string;
    title: string[];
    sub: string;
    try: string;
    shape: string;
    mood: string;
    name: string;
    shapes: { id: string; label: string }[];
    moods: { id: string; label: string }[];
    powers: Power[];
    preview: string;
  };
  app: {
    eyebrow: string;
    title: string;
    sub: string;
    captions: string[];
    /** The shorter line the phone design uses. */
    subShort: string;
    tabsLabel: string;
    tabs: { id: AppTab; label: string; alt: string }[];
  };
  news: {
    eyebrow: string;
    title: string;
    sub: string;
    items: { id: NewsItem; title: string; body: string }[];
  };
  oss: {
    eyebrow: string;
    title: string;
    /** `short*` are the shorter lines the phone design uses; they fall back to the full ones. */
    promises: { title: string; body: string; shortTitle?: string; shortBody?: string }[];
    star: string;
    /** Shown when GitHub can't be reached or has no stars yet. Empty means no count at all. */
    starFallback: string;
    repo: string;
    credit: string;
    creditShort: string;
  };
  install: {
    eyebrow: string;
    title: string;
    note: string;
    tabs: { id: 'linux' | 'macos' | 'windows'; label: string; badge?: string }[];
    steps: { title: string; body: string }[];
    firstBot: { name: string; says: string };
    windowsBody: string;
    setupAlt: string;
    windowsLink: string;
    mobileHint: string;
    copyLong: string;
    copyFailNote: string;
    quick: string[];
  };
  faq: {
    eyebrow: string;
    title: string;
    sub: string;
    items: { q: string; a: string }[];
  };
  footer: {
    cta: string;
    credits: string;
    links: { label: string; href: string }[];
    langLabel: string;
    langSwitch: string;
  };
}
