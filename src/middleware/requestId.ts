import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

// Accept a caller's ID only if it looks sane, so nobody can inject huge or odd strings into logs.
const SAFE_ID = /^[A-Za-z0-9._-]{1,100}$/;

// Gives every request an ID. It goes into every log line and back to the
// caller in a response header, so one request can be followed end to end.
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get(REQUEST_ID_HEADER);
  const id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  req.id = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
};
