import { useState } from "react";
import { CloseIcon } from "./Icons.tsx";

const NEW_HOST = "celtifier.com";
const OLD_HOST_SUFFIX = ".github.io";

interface MovedNoticeProps {
  readonly hostname?: string;
}

/** On the old address, says how to carry work over, as browser storage does not follow to the new one. */
export function MovedNotice({ hostname = globalThis.location?.hostname ?? "" }: MovedNoticeProps) {
  const [isDismissed, setDismissed] = useState(false);

  if (isDismissed || !hostname.endsWith(OLD_HOST_SUFFIX)) {
    return null;
  }

  return (
    <div className="studio-warning-pill studio-moved-notice" role="status">
      <span>
        Celtifier has moved to{" "}
        <a href={`https://${NEW_HOST}/`} target="_blank" rel="noopener">
          {NEW_HOST}
        </a>
        , and this address will close. Your work does not move by itself: save the project here, then load the file
        there. For each motif, clear the canvas, stamp it, save it as a project, and add that file to Motifs there.
      </span>
      <button
        type="button"
        className="studio-warning-close"
        aria-label="Dismiss move notice"
        title="Dismiss until the next visit"
        onClick={() => setDismissed(true)}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
