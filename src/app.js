import express from 'express';
import { cors } from './middleware/cors.js';
import { currentUser } from './middleware/currentUser.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import usersRouter from './routes/users.js';
import postsRouter from './routes/posts.js';
import commentsRouter from './routes/comments.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors);
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.use('/api', currentUser);
  app.use('/api/users', usersRouter);
  app.use('/api/posts', postsRouter);
  app.use('/api', commentsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

export default createApp();
