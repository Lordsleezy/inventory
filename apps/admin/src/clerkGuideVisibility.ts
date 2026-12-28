import { createContext, useContext } from 'react';

/** Clerk guides are shown only to staff. Default preserves standalone clerk screens. */
export const HideClerkGuidesContext = createContext(false);

export function useHideClerkGuides() {
  return useContext(HideClerkGuidesContext);
}
