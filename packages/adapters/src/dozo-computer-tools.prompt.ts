import type { ComputerSizeSpec } from "@rakazo/contracts";

/** What the bot computer image carries beyond the base tools; the ones it lacks are named by upstream's sentence. */
export const COMPUTER_EXTRA_TOOLS =
  "Also installed: Node.js and npm (`npm i -g` installs into your home), ffmpeg, tesseract OCR (English and Turkish), gcc, g++ and make for packages that build natively, and LibreOffice for documents (`soffice --headless --convert-to pdf <file>` handles docx, xlsx and pptx).";

/** This run's memory and vCPUs, from the plan's size. */
export function computerLimitsInstruction(spec: ComputerSizeSpec): string {
  return `This computer has ${spec.vcpus} vCPU${spec.vcpus === 1 ? "" : "s"} and ${spec.memoryGb} GB of memory; LibreOffice and the browser together can exhaust a small one.`;
}
