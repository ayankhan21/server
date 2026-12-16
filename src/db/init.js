import { readFile } from 'node:fs/promises';
import { pool } from './pool.js';

const SEED_USERS = [
  { username: 'alice', displayName: 'Alice Johnson', bio: 'Frontend dev. Coffee, CSS, and long walks through the DOM.' },
  { username: 'bob', displayName: 'Bob Smith', bio: 'Backend tinkerer. Postgres enjoyer.' },
  { username: 'carol', displayName: 'Carol Diaz', bio: 'Product designer who writes about UX and small details.' },
  { username: 'dave', displayName: 'Dave Lee', bio: 'Mobile engineer. React Native all day.' },
];

// [authorIndex, title, body, hoursAgo]
const SEED_POSTS = [
  [0, 'Why I still love plain CSS', 'Utility frameworks are great, but there is something calming about a well-organized stylesheet. Here are a few patterns that keep mine sane.', 2],
  [1, 'Indexes you probably forgot', 'Foreign keys do not get indexes automatically in Postgres. If you delete parents often, your cascades will thank you for adding them.', 5],
  [2, 'Designing empty states', 'An empty list is the first thing many users see. Make it friendly, explain what goes there, and give them one obvious next action.', 9],
  [3, 'Expo makes onboarding painless', 'Scan a QR code, see your app on a real device. That feedback loop is why I keep reaching for Expo on new projects.', 14],
  [0, 'Small components, big wins', 'Breaking a page into tiny components felt like overkill until I had to change the button style in 40 places.', 26],
  [1, 'Pagination: offset vs cursor', 'Offset pagination is simple and fine for small feeds. Cursor pagination shines once data changes underneath you.', 40],
  [2, 'Color contrast matters', 'Light grey on white looks elegant in a mockup and is unreadable in sunlight. Check your contrast ratios.', 55],
  [3, 'Hello, blog!', 'First post on this little blog. Expect notes on mobile dev, tooling, and the occasional rant about build systems.', 72],
];

// [postIndex, authorIndex, body]
const SEED_COMMENTS = [
  [0, 1, 'Plain CSS forever. Nice write-up!'],
  [0, 2, 'Cascade layers changed the game for me.'],
  [1, 0, 'Learned this the hard way last month.'],
  [1, 3, 'Bookmarking this.'],
  [2, 0, 'Love the "one obvious next action" rule.'],
  [3, 1, 'Expo Go is magic.'],
  [3, 2, 'Agreed, the QR flow is so smooth.'],
  [5, 3, 'Cursor pagination FTW once the feed gets busy.'],
  [7, 0, 'Welcome! Looking forward to more posts.'],
];

// [postIndex, userIndex, value]
const SEED_REACTIONS = [
  [0, 1, 1], [0, 2, 1], [0, 3, -1],
  [1, 0, 1], [1, 2, 1], [1, 3, 1],
  [2, 0, 1], [2, 1, -1],
  [3, 0, 1], [3, 1, 1], [3, 2, 1],
  [4, 3, 1],
  [5, 0, -1], [5, 2, 1],
  [6, 1, 1],
  [7, 0, 1], [7, 1, 1], [7, 2, 1],
];

async function seed(client) {
  const userIds = [];
  for (const u of SEED_USERS) {
    const { rows } = await client.query(
      `INSERT INTO users (username, display_name, bio, avatar_url, created_at)
       VALUES ($1, $2, $3, $4, now() - interval '30 days') RETURNING id`,
      [u.username, u.displayName, u.bio, `https://i.pravatar.cc/150?u=${u.username}`],
    );
    userIds.push(rows[0].id);
  }

  const postIds = [];
  for (const [authorIdx, title, body, hoursAgo] of SEED_POSTS) {
    const { rows } = await client.query(
      `INSERT INTO posts (author_id, title, body, created_at, updated_at)
       VALUES ($1, $2, $3, now() - make_interval(hours => $4), now() - make_interval(hours => $4))
       RETURNING id`,
      [userIds[authorIdx], title, body, hoursAgo],
    );
    postIds.push(rows[0].id);
  }

  for (const [postIdx, authorIdx, body] of SEED_COMMENTS) {
    const hoursAgo = SEED_POSTS[postIdx][3] - 1;
    await client.query(
      `INSERT INTO comments (post_id, author_id, body, created_at)
       VALUES ($1, $2, $3, now() - make_interval(hours => $4))`,
      [postIds[postIdx], userIds[authorIdx], body, Math.max(hoursAgo, 0)],
    );
  }

  for (const [postIdx, userIdx, value] of SEED_REACTIONS) {
    await client.query(
      'INSERT INTO reactions (post_id, user_id, value) VALUES ($1, $2, $3)',
      [postIds[postIdx], userIds[userIdx], value],
    );
  }
}

export async function initDb() {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize concurrent initializers (e.g. dev server + tests).
    await client.query('SELECT pg_advisory_xact_lock(424242)');
    await client.query(schema);
    const { rows } = await client.query('SELECT count(*)::int AS n FROM users');
    if (rows[0].n === 0) {
      await seed(client);
      console.log('Seeded database with sample data');
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
