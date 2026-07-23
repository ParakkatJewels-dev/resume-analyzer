import { useEffect } from 'react';

// Sets the browser-tab title for the current page. No cleanup on unmount —
// the next page sets its own title, and index.html provides the default.
export default function usePageTitle(title) {
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
}
