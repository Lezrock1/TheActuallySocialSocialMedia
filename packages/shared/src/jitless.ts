import { z } from "zod";

// The web app's Content-Security-Policy forbids eval; without this zod probes it with new Function on first use.
z.config({ jitless: true });
