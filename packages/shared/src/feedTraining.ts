import type { FeedItem, SuggestionFeedback } from "./index.js";
import { extractHashtags } from "./hashtags.js";

type PickItem = Exclude<FeedItem, { type: "follow" }>;
export const TRAINING_LIMIT = 120;
export const SIGNAL_LIMIT = 12;

// Non-secret identifiers for matching topics across feeds. Do not retain a
// caption, URL or a copy of the media when a person trains For You.
function id(value: string) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ value.charCodeAt(i), 0x85ebca6b);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export function trainingKey(item: PickItem) {
  const identity = item.type === "post" ? "post:" + item.post.id
    : item.external.platform + ":" + (item.external.platform === "mastodon" ? item.external.url : item.external.externalId);
  return "train:" + id(identity);
}

export function suggestionSource(item: PickItem) {
  return item.type === "post" ? "person:" + item.post.author.id
    : "source:" + item.external.platform + ":" + item.external.profileUrl.slice(0, 900);
}

// A small bilingual vocabulary connects related descriptions even without
// a common hashtag. Exact terms and tags still work outside these groups.
const topics = [
  "architecture architektur buildings gebäude bauhaus interior architekturphotographie",
  "nature natur outdoor outdoors wandern hiking mountains berge wildlife wildlifephotography landschaft landscape umwelt climate klima",
  "astronomy space spaceflight astronomie weltraum nasa planets universum universe moon mond astrophotography",
  "science wissenschaft forschung research physik physics biology biologie chemie chemistry sciencecommunication",
  "travel traveling travelling reisen reise urlaub backpacking destinations vacation",
  "photo photos photography fotografie fotografieren fotos foto landscapephotography camera kamera streetphotography",
  "art kunst malerei painting illustration drawing sketchbook digitalart design grafik",
  "music musik concert konzert piano guitar gitarre festival album bands",
  "sport sports basketball tennis olympics olympia leichtathletik marathon running laufen",
  "football soccer fußball fussball bundesliga championsleague premierleague torwart",
  "cycling fahrrad radfahren bikes bicycle mountainbike radsport",
  "gaming games videogames videospiele zocken gamedev indiegames nintendo playstation xbox esports",
  "food essen kochen baking backen cooking rezept rezepte recipes recipe küche lecker vegetarian vegan",
  "film movies kino filme cinema series serien movie netflix trailer",
  "education bildung lernen unterricht studying study tutorial schule wissen",
  "books book bücher lesen literatur literature roman reading booksky bookstodon",
  "tech technology technologie technik gadgets smartphone iphone android software code coding programmieren javascript linux opensource",
  "ai ki llm chatgpt machinelearning artificialintelligence künstlicheintelligenz robotics roboter",
  "finance finanzen wirtschaft economy markets börse investing stocks aktien business geld",
  "news nachrichten politik politics wahlen elections parliament regierung government",
  "cars auto autos automotive elektroauto motorsport formula1 formel1",
  "dogs dog hund hunde cats cat katzen katze birds vogel vögel birding animals tiere",
  "comedy humor funny lustig memes meme witze satire",
];
const groups = new Map(topics.flatMap(line => {
  const words = line.split(" ");
  return words.map(term => [term, words[0]] as const);
}));
// Link clearly defined video categories to terms on other platforms.
// Broad buckets such as Entertainment do not imply a specific interest.
const videoGroups: Record<string, string> = {
  "1": "film", "2": "cars", "10": "music", "15": "animals", "17": "sport", "19": "travel",
  "20": "gaming", "23": "comedy", "25": "news", "27": "education",
};
// These describe distribution or format, not a subject. A swipe on a
// #shorts clip should teach its topic across formats. The independent
// Shorts preference still decides whether short clips are eligible.
const formatTags = new Set((
  "short shorts ytshorts youtubeshorts youtubeshort shortvideo shortvideos shortsvideo ytshort " +
  "reel reels insta instareels tiktok viral viralvideo viralshorts viralvideos trending trend trends trendingnow trendingvideo trendingshorts " +
  "foryou foryoupage fyp fy fypシ explore explorepage feed recommended subscribe follow share repost " +
  "video videos youtube bluesky mastodon"
).split(" "));

const common = new Set(("this that those these their they them with from some just into what when only really like best more " +
  "will have about make made than been your here today there would could should first every which where being after before " +
  "watch video post youtube mastodon bluesky share link shorts thread https " +
  "eine einen einem einer eines aber oder noch dass sind nicht wird werden auch über nach habe haben kann hier " +
  "euch heute dieser dieses diese diesen dann schon wieder sehr mehr immer sich für meine ganz weil jetzt gibt").split(" "));

// The server reuses the same immutable public posts for every page and
// reader in a catalog. Cache only their features, never scores or ratings.
// The entries expire automatically when the catalog is replaced.
const catalogSignals = new WeakMap<object, string[]>();

function getSignals(item: PickItem) {
  const cached = item.type === "external" && catalogSignals.get(item.external);
  if (cached) return cached;
  const text = ((item.type === "post" ? item.post.text : item.external.text) ?? "")
    .slice(0, 1600).normalize("NFC").toLowerCase().replace(/https?:\/\/\S+|www\.\S+|@[\w.-]+/gu, " ");
  const tags = extractHashtags(text).filter(tag => !formatTags.has(tag)).slice(0, 4);
  const words = [...new Set(text.match(/[\p{L}\p{N}]+/gu) ?? [])].filter(word => !common.has(word) && !formatTags.has(word));
  const categories = new Set<string>();
  if (item.type === "external" && item.external.platform === "youtube") {
    const group = groups.get(videoGroups[item.external.videoCategoryId ?? ""]);
    if (group) categories.add(group);
  }
  for (const word of words) {
    const group = groups.get(word);
    if (group) categories.add(group);
  }
  const terms = words.filter(word => word.length >= 4 && word.length <= 40 && /\p{L}/u.test(word) && !tags.includes(word));
  const signals = [
    "author:" + id(suggestionSource(item)),
    ...tags.map(tag => "tag:" + id(tag)),
    ...[...categories].slice(0, 3).map(group => "group:" + id(group)),
    ...terms.slice(0, 7).map(word => "word:" + id(word)),
  ].slice(0, SIGNAL_LIMIT);
  if (item.type === "external") catalogSignals.set(item.external, signals);
  return signals;
}

export function trainingExample(item: PickItem, vote: SuggestionFeedback["vote"]): SuggestionFeedback {
  return { key: trainingKey(item), vote, signals: [...getSignals(item)] };
}

const weights = { tag: 24, group: 18, author: 9, word: 6 };

// Fit a small signed interest profile from explicit ratings, newest first.
// Older ratings fade. Repeated matches saturate so unrelated work still
// has a chance to surface and one swipe never bans an entire creator.
export function trainRanker(feedback: SuggestionFeedback[]) {
  // Count each swipe once per candidate, using its strongest shared
  // feature. Multiple tags on a single video must not outweigh a pattern
  // repeated across several independent choices.
  const examplesBySignal = new Map<string, number[]>();
  const votes: number[] = [];
  for (const { vote, signals } of feedback) {
    if (!signals?.length) continue;
    const index = votes.length;
    votes.push((vote === "more" ? 1 : -1) * Math.pow(0.5, index / 32));
    for (const signal of signals) {
      const examples = examplesBySignal.get(signal);
      if (examples) examples.push(index);
      else examplesBySignal.set(signal, [index]);
    }
  }
  const strongest = new Uint8Array(votes.length);
  return (item: PickItem) => {
    if (votes.length === 0) return 0;
    strongest.fill(0);
    for (const signal of getSignals(item)) {
      const examples = examplesBySignal.get(signal);
      if (!examples) continue;
      const weight = weights[signal.split(":")[0] as keyof typeof weights];
      for (const index of examples) strongest[index] = Math.max(strongest[index], weight);
    }
    let hours = 0;
    for (let i = 0; i < strongest.length; i++) hours += votes[i] * strongest[i];
    return Math.max(-60, Math.min(60, hours));
  };
}
