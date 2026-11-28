// All "what time is it" questions go through here, so tests can pretend it is any time.
// The server clock is the only source of truth: clients can never send their own time.
export const clock = {
  now: (): Date => new Date(),
};
