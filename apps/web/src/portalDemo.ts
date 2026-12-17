import { createContext } from "react";

/**
 * Set while admin-center links can't be followed, and why:
 *
 * - "demo": the sample tenant. Its ids are made up, so a link would lead nowhere.
 * - "snapshot": a tenant opened from a file. Its links are real, but they
 *   belong to that tenant, and opening one would land in whatever tenant the
 *   admin's browser is signed in to.
 *
 * Either way the mark is drawn inactive, with a note saying why.
 */
export type PortalInactive = false | "demo" | "snapshot";
export const PortalDemoContext = createContext<PortalInactive>(false);

/**
 * Admin-center addresses for the policies in the current simulation, by policy
 * name. By name because that is all a baseline row carries about its source; a
 * name two policies share is left out, since it could point at either.
 */
export const PolicyLinksContext = createContext<ReadonlyMap<string, string>>(new Map());
