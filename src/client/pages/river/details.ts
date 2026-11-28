// River page: grade, length and character.

import type { SectionDetail } from '../../../shared/types.ts';
import { h } from '../../dom.ts';
import { characterLabel, gradeLabel } from '../../labels.ts';

/** Grade, length and character, whichever the section has. */
export function sectionDetails(d: SectionDetail): [string, string][] {
  // Consistent spacing: "1(2)" -> "1 (2)", like "3/4 (5)".
  const grade = d.grade_text ? gradeLabel(d.grade_text).replace(/^Grade\s*/i, '').replace(/\s*\(/g, ' (').trim() : '';
  const items: [string, string | null][] = [
    ['Grade', grade || null],
    ['Length', d.length_text],
    ['Character', characterLabel(d.character)],
  ];
  return items.filter((i): i is [string, string] => !!i[1]);
}

/** Grade, length and character along the bottom edge of the status band. */
export function detailsStrip(d: SectionDetail): HTMLElement | null {
  const present = sectionDetails(d);
  if (!present.length) return null;
  return h(
    'dl',
    { class: 'hero-details' },
    present.map(([k, v]) => h('div', { class: 'hero-detail' }, h('dt', null, k), h('dd', null, v!))),
  );
}
