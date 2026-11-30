import { memo, useEffect, useState } from 'react';
import { decorItems, today, withDraft, type DecorItem } from '../decor';
import { createMeasure, loadFaces } from '../decorMeasure';
import { runFamily, textRuns } from '../fonts';
import { useStore } from '../store';

const ANCHOR = { left: 'start', center: 'middle', right: 'end' } as const;

/** A page's header / footer texts and watermark, drawn over its raster and under its objects, in the main view and
 *  (with `scale`) in its thumbnail. SVG text sits with its baseline exactly on the item's anchor, as the export
 *  writes it; no kerning, since the export places glyphs by their advance widths alone.
 *  A watermark behind the page content gets a layer of its own that is multiplied onto the raster: the raster is
 *  painted white where the page is blank, so the layer cannot simply go under it. On white paper this looks like
 *  the saved file; over the page's own colours and pictures it shows through, where in the file they cover it. */
export const DecorLayer = memo(function DecorLayer({ page, w, h, scale = 1 }: { page: string; w: number; h: number; scale?: number }) {
  const decor = useStore((s) => s.doc.decor);
  const edit = useStore((s) => s.ui.decorEdit); // an open panel's draft is shown in place of the applied setting
  // the page's position, looked up only while there is something to number
  const num = useStore((s) => (s.doc.decor || s.ui.decorEdit ? s.doc.pages.findIndex((p) => p.id === page) + 1 : 0));
  const total = useStore((s) => s.doc.pages.length);
  const name = useStore((s) => s.ui.name);
  // fitting a long header or footer text may need a font that is not read yet: read it, then lay out again
  const { measure, missing } = createMeasure();
  const items = num ? decorItems(withDraft(decor, edit), num, total, { w, h }, { name, date: today(), measure }) : [];
  const wanted = missing.join();
  const [, setRead] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let off = false;
    void loadFaces(wanted.split(',')).then((ok) => { if (ok && !off) setRead((n) => n + 1); });
    return () => { off = true; };
  }, [wanted]);
  if (!items.length) return null;
  const layer = (behind: boolean) => {
    const mine = items.filter((it) => !!it.behind === behind);
    return mine.length > 0 && (
      <svg className={behind ? 'decor-layer behind' : 'decor-layer'} width={w * scale} height={h * scale} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        {mine.map((it, i) => <Item key={i} it={it} />)}
      </svg>
    );
  };
  return <>{layer(true)}{layer(false)}</>;
});

function Item({ it }: { it: DecorItem }) {
  const transform = it.angle ? `rotate(${-it.angle} ${it.x} ${it.y})` : undefined;
  const pic = it.image;
  if (pic) {
    return (
      <image
        href={pic.src} x={it.x - pic.w / 2} y={it.y - pic.h / 2} width={pic.w} height={pic.h}
        preserveAspectRatio="none" opacity={it.opacity} transform={transform}
      />
    );
  }
  return (
    <text
      x={it.x} y={it.y} textAnchor={ANCHOR[it.align]} fontSize={it.size} fill={it.color} opacity={it.opacity}
      transform={transform}
      // inline, over the fixed weight of the stylesheet
      style={{ fontWeight: it.bold ? 700 : undefined, fontStyle: it.italic ? 'italic' : undefined }}
    >
      {/* one run per face, as the export sets them (fonts.ts textRuns) */}
      {textRuns(it.font, it.text).map((r, i) => <tspan key={i} style={{ fontFamily: runFamily(it, r.face) }}>{r.text}</tspan>)}
    </text>
  );
}
