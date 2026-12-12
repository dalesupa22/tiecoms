/** CH113 (escritorio): muestra el PDF del computador que se abrió con «Abrir con → chaggu» o «Firmar o editar un PDF…». */
import { lazy, Suspense } from 'react';
import { closeLocalPdf, useLocalPdf } from '../local-pdf.ts';

const PdfSheet = lazy(() => import('./Sign.tsx'));

export default function LocalPdfHost() {
  const pdf = useLocalPdf();
  if (!pdf) return null;
  return <Suspense fallback={null}><PdfSheet key={pdf.id} local={pdf} onClose={() => closeLocalPdf(pdf.id)} /></Suspense>;
}
