// @ts-check
/** A valid lesson for tests, with changes. */

/**
 * @param {Partial<import('../../../src/lessons/format.js').Lesson>} [changes]
 * @returns {import('../../../src/lessons/format.js').Lesson}
 */
export function sampleLesson(changes = {}) {
  return {
    id: 'sample-lesson',
    title: 'Upload names are chosen by strangers',
    applies: ['uploads', 'files'],
    kinds: ['web'],
    severity: 'medium',
    source: 'a review',
    mistake: 'A gallery stored pictures under the name the visitor sent.',
    rule: ['Give every upload a new random name.'],
    counterCase: 'The owner still wants to see the original name.',
    check: ['Given a picture named "../x", when it is uploaded, then it lands in the upload folder.'],
    ...changes,
  };
}
