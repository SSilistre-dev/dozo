import { Spinner } from "@rakazo/ui-web";
import type { ComponentProps, ReactNode } from "react";
import { isPendingArtifactId } from "../../../lib/composer/dozo-pending-send";
import { MessageImageRow as UpstreamMessageImageRow } from "./image-gallery";
import { ArtifactImage as UpstreamArtifactImage } from "./message-cards";

/** A picture still uploading: shown from the device, dimmed, with the loading spinner over it. */
function Uploading({ children }: { children: ReactNode }) {
  return (
    <div className="relative">
      <div className="opacity-60">{children}</div>
      <Spinner className="absolute inset-0 m-auto size-6 text-foreground" />
    </div>
  );
}

export function ArtifactImage(props: ComponentProps<typeof UpstreamArtifactImage>) {
  return isPendingArtifactId(props.artifactId) ? (
    <Uploading>
      <UpstreamArtifactImage {...props} />
    </Uploading>
  ) : (
    <UpstreamArtifactImage {...props} />
  );
}

export function MessageImageRow(props: ComponentProps<typeof UpstreamMessageImageRow>) {
  return props.images.some((image) => isPendingArtifactId(image.artifactId)) ? (
    <Uploading>
      <UpstreamMessageImageRow {...props} />
    </Uploading>
  ) : (
    <UpstreamMessageImageRow {...props} />
  );
}
