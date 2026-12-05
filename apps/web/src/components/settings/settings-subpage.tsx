import * as React from "react";

/** Receives the label of the page open inside a Settings section (an editor), or null. */
const SubPageContext = React.createContext<(label: string | null) => void>(() => {});

export const SettingsSubPageProvider = SubPageContext;

/** Shows `label` after the section name in the Settings breadcrumb while the caller is mounted. */
export function useSettingsSubPage(label: string) {
  const setSubPage = React.use(SubPageContext);
  React.useEffect(() => {
    setSubPage(label);
    return () => setSubPage(null);
  }, [setSubPage, label]);
}

/** The enclosing breadcrumb's setter, for a section that also wants to know it is on a sub page. */
export function useSettingsSubPageSetter() {
  return React.useContext(SubPageContext);
}

/** Set by a header with its own back arrow (a phone's), to hold the open page's way back. */
const BackContext = React.createContext<React.RefObject<(() => void) | null> | null>(null);

export const SettingsBackProvider = BackContext;

/**
 * Hands `onBack` to the enclosing header's back arrow while the caller is mounted, so leaving that
 * way asks the same questions. False when there is no such header: the caller shows its own arrow.
 */
export function useSettingsBack(onBack: () => void) {
  const back = React.useContext(BackContext);
  React.useEffect(() => {
    if (!back) return;
    back.current = onBack;
    return () => {
      back.current = null;
    };
  });
  return back !== null;
}
