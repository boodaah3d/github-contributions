// Serves GET /api/:username. Everything else is a static file from /public.
const GITHUB_API = 'https://api.github.com/graphql';
const YEARS_PER_QUERY = 5;
const CACHE_SECONDS = 3600;
const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function github(env, query, login) {
  const res = await fetch(GITHUB_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'contribution-stack',
    },
    body: JSON.stringify({ query, variables: { login } }),
  });
  if (res.status === 401) {
    throw new ApiError(500, "GitHub rejected this site's token. It may have expired.");
  }
  if (res.status === 403 || res.status === 429) {
    throw new ApiError(503, 'GitHub is limiting requests right now. Try again in a few minutes.');
  }
  if (!res.ok) throw new ApiError(502, `GitHub returned an error (${res.status}). Try again shortly.`);

  const { data, errors } = await res.json();
  if (errors?.some(e => e.type === 'NOT_FOUND')) {
    throw new ApiError(404, `There's no GitHub user named "${login}". Organizations don't have a contribution chart.`);
  }
  if (errors?.some(e => e.type === 'RATE_LIMITED')) {
    throw new ApiError(503, 'GitHub is limiting requests right now. Try again in a few minutes.');
  }
  if (errors?.length || !data?.user) {
    console.error('GitHub GraphQL errors', JSON.stringify(errors));
    throw new ApiError(502, "GitHub couldn't return this chart. Try again shortly.");
  }
  return data.user;
}

const PROFILE_QUERY = `query($login: String!) {
  user(login: $login) { login name avatarUrl(size: 96) contributionsCollection { contributionYears } }
}`;

const yearsQuery = years => `query($login: String!) {
  user(login: $login) {
    ${years.map(y => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") {
      contributionCalendar { weeks { contributionDays { date contributionCount contributionLevel } } }
    }`).join('\n')}
  }
}`;

async function loadStack(env, username) {
  if (!env.GITHUB_TOKEN) throw new ApiError(500, 'This site has no GITHUB_TOKEN secret set yet.');

  const profile = await github(env, PROFILE_QUERY, username);
  const listed = profile.contributionsCollection.contributionYears;
  const newest = Math.max(...listed);
  // Fill any gaps so the years stay consecutive.
  const years = listed.length
    ? Array.from({ length: newest - Math.min(...listed) + 1 }, (_, i) => newest - i)
    : [];

  const chunks = [];
  for (let i = 0; i < years.length; i += YEARS_PER_QUERY) chunks.push(years.slice(i, i + YEARS_PER_QUERY));
  const calendars = Object.assign({}, ...await Promise.all(
    chunks.map(chunk => github(env, yearsQuery(chunk), username))
  ));

  const today = new Date().toISOString().slice(0, 10);
  return {
    login: profile.login,
    name: profile.name,
    avatarUrl: profile.avatarUrl,
    years: years.map(year => {
      const days = calendars[`y${year}`].contributionCalendar.weeks
        .flatMap(w => w.contributionDays)
        .filter(d => d.date.startsWith(`${year}-`) && d.date <= today)
        .map(d => ({ date: d.date, count: d.contributionCount, level: LEVELS.indexOf(d.contributionLevel) }));
      return { year, total: days.reduce((sum, d) => sum + d.count, 0), days };
    }),
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/([a-z\d_-]{1,60})$/i);
    if (!match) return Response.json({ error: "That isn't a valid GitHub username." }, { status: 404 });
    if (request.method !== 'GET') return Response.json({ error: 'Use GET.' }, { status: 405 });

    const username = match[1].toLowerCase();
    const cacheKey = new Request(`${url.origin}/api/${username}`);
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;

    try {
      const response = Response.json(await loadStack(env, username), {
        headers: { 'Cache-Control': `public, max-age=${CACHE_SECONDS}` },
      });
      ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
      return response;
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      const message = err instanceof ApiError ? err.message : 'Something broke while loading this chart. Try again shortly.';
      return Response.json({ error: message }, { status: err.status ?? 500 });
    }
  },
};
