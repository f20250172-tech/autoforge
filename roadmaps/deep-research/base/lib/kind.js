// @ts-check
/** What catalogues of scientific works call a work, in the words of the research bot. */

/** A notice, a letter and a report say nothing about how good a proof they are, so none of them is called a paper. */
const KINDS = {
  paper: [
    'article', 'journal-article', 'research-article', 'proceedings-article', 'conference-paper',
    'dissertation', 'thesis',
  ],
  preprint: ['preprint', 'posted-content'],
  review: ['review', 'review-article', 'systematic-review', 'meta-analysis'],
  comment: ['peer-review', 'comment'],
  article: ['letter', 'editorial', 'report', 'retraction', 'erratum', 'correction', 'news'],
  book: ['book', 'monograph', 'edited-book', 'book-chapter', 'book-section'],
  data: ['dataset', 'data-paper'],
  encyclopaedia: ['reference-entry'],
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([kind, types]) => types.map((type) => [type, kind])));

/**
 * @param {unknown} type what the source says, such as "journal-article" or "Review Article"
 * @returns {string} the kind, or "" when the source says nothing or something that has no kind here
 */
export function kindOfWork(type) {
  return typeof type === 'string' ? KIND_OF.get(type.trim().toLowerCase().replace(/[\s_]+/g, '-')) ?? '' : '';
}
