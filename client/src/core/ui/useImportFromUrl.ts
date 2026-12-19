import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

/**
 * The editors' half of From URL (PLAN-45): whether the dialog is open, the
 * button focus returns to, and the `?from=<github-url>` prefill.
 *
 * `?from=` is read only where `fromLinks` is true (an unsaved editor: opening
 * a link must never offer to overwrite a saved document). It opens the dialog
 * with the link filled in and requests nothing, so a crawler or a link preview
 * that runs the page cannot spend the network's GitHub budget, and an opened
 * link cannot touch the buffer or a draft. The parameter is removed with a
 * replace navigation, so Back does not open the dialog again.
 */
export function useImportFromUrl(fromLinks: boolean) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [initialUrl, setInitialUrl] = useState<string | undefined>(undefined);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!fromLinks) return;
    const params = new URLSearchParams(window.location.search);
    const from = params.get('from');
    if (from === null) return;
    params.delete('from');
    const search = params.toString();
    navigate(
      {
        pathname: window.location.pathname,
        search: search ? `?${search}` : '',
        hash: window.location.hash,
      },
      { replace: true },
    );
    setInitialUrl(from);
    setOpen(true);
    // navigate's identity churns; arriving at an unsaved editor is the event.
  }, [fromLinks]);

  return {
    open,
    initialUrl,
    buttonRef,
    show: () => {
      setInitialUrl(undefined);
      setOpen(true);
    },
    close: () => setOpen(false),
  };
}
