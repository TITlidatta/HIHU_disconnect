import { config } from 'zod';

// Zod would try to generate code, which our security policy forbids. This must run before the first schema is made.
config({ jitless: true });
