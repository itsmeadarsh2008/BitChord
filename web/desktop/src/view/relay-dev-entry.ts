/**
 * Development entry for the relay (see scripts/eb-build.mjs for production).
 * web/app's dev server serves this file from outside its root when
 * BITCHORD_EB_DEV=1 (see app/vite.config.ts); it pulls in the same relay the
 * packaged app bundles.
 */
import "./relay";
