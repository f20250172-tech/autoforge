// @ts-check
/**
 * The part of lib/browser-in-page.js that finds the one element in the same entry as a text, for `click` with `beside`.
 * It is sent into the page as text as well, so it can use nothing from outside of itself.
 */

/**
 * The parts of one entry belong together: in a list item, a table row, an article or another repeated element, what
 * stands beside the text is meant, whatever the parts look like. What stands in the entry of something else never is.
 * Parts that look alike, each with a text of its own, are entries themselves when a heading or another text stands
 * before them in the same entry, or when they stand in a cell: a day with its bookings, for example.
 * @param {object} given
 * @param {any[]} given.wanted the visible elements that could be meant, at least one
 * @param {string} given.what the selector and the text that they were found by, for the message
 * @param {string} given.text what they must stand beside, in quotation marks
 * @param {(node: any) => boolean} given.shows whether an element shows this text
 * @param {(node: any) => string} given.textOf
 * @param {(node: any) => string} given.name its opening tag
 * @param {(text: any) => string} given.quote
 * @returns {{ problem?: string, meant?: any }} `meant`: the only one in the smallest part of the page that shows the text too
 */
export function besideText({ wanted, what, text, shows, textOf, name, quote }) {
  const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING
  /** Its text without that of its buttons and links. @param {any} one */
  const ownText = (one) => [...one.querySelectorAll('button, a, input, select')]
    .reduce((rest, button) => rest.replace(textOf(button), ' '), textOf(one)).trim();
  const isEntry = (/** @type {any} */ one) => /^(?:li|tr|article|tbody)$/.test(one.localName);
  const shareClass = (/** @type {any} */ a, /** @type {any} */ b) => a.localName === b.localName
    && [...a.classList].some((one) => b.classList.contains(one));
  const alike = (/** @type {any} */ a, /** @type {any} */ b) => shareClass(a, b)
    || (a.localName === b.localName && a.className === b.className);
  const siblings = (/** @type {any} */ one) => [...(one.parentElement?.children ?? [])].filter((other) => other !== one);

  /** Whether an entry shows a text before the first part like this one, such as a heading. Then they are a list under it.
   * @param {any} entry @param {any} around in it, the element that holds the parts @param {any} mine */
  const hasHeading = (entry, around, mine) => {
    const says = (/** @type {any} */ node) => (node.nodeType === 3 ? node.data.trim() !== ''
      : node.nodeType === 1 && node.getClientRects().length > 0 && !node.matches('button, a, input, select') && ownText(node) !== '');
    for (let at = around, first = [...around.children].find((one) => alike(one, mine)); ; first = at, at = at.parentElement) {
      const nodes = [...at.childNodes];
      if (nodes.slice(0, nodes.indexOf(first)).some(says)) return true;
      if (at === entry) return false;
    }
  };
  /** Whether two parts that look alike are parts of one entry, and not two entries.
   * @param {any} around the smallest element with both @param {any} mine @param {any} other */
  const areParts = (around, mine, other) => {
    const entry = around.closest('li, article, td, th');
    // A cell is itself a part of an entry: what is alike in it is a list.
    if (/^t/.test(entry?.localName ?? '')) return false;
    // A value with a name of its own before it: <dt>Name</dt><dd>Ann</dd><dt>Status</dt><dd>open</dd>
    const isNamed = [mine, other].every((one) => one.localName === 'dd' && one.previousElementSibling?.localName === 'dt');
    if (!isNamed && hasHeading(entry ?? around, around, mine)) return false;
    // Parts with a class in common, inside of something that stands alone, could as well be a list of their own.
    if (entry?.localName === 'li' || (entry && !shareClass(mine, other))) return true;
    if (entry === around && siblings(around).some((one) => one.localName === around.localName)) return true;
    return siblings(around).some((one) => (shareClass(one, around) && !shareClass(mine, other))
      || (around.id === '' && alike(one, around) && one.childElementCount === around.childElementCount));
  };
  /** Whether the text stands in another entry than the button.
   * @param {any} button @param {any} around the smallest element with both of them */
  const isApart = (button, around) => {
    if (/^(?:body|html)$/.test(around.localName)) return true; // no entry holds both
    // What stands in an entry itself, such as the heading of an article, is meant for the lists in it as well.
    const heads = /^(?:li|tr|article)$/.test(around.localName)
      && ![...around.querySelectorAll('li, tr, article')].some((one) => shows(one));
    let mine = button;
    for (let at = button; at !== around; at = at.parentElement) {
      // One without a text of its own is a place for a button.
      if (isEntry(at) && ownText(at) !== '' && !(heads && at.localName !== around.localName)) return true;
      mine = at;
    }
    const others = [...around.children].filter((one) => one !== mine && shows(one));
    return others.length > 0 && others.every((other) => {
      if (/^(?:td|th)$/.test(mine.localName)) return false; // cells of one row
      // An entry inside of an entry of the same kind, such as the answer to a comment, is one of its own.
      const inner = around.localName === 'li' || around.localName === 'article' ? around.localName : null;
      if (inner && [other, ...other.querySelectorAll(inner)].some((one) => one.localName === inner && shows(one))) {
        return true;
      }
      if (mine !== button && alike(mine, other)) {
        return isEntry(mine) || (ownText(mine) !== '' && !areParts(around, mine, other));
      }
      // A flat list: heading, content, heading, content.
      if (!/^(?:dt|h[1-6])$/.test(other.localName)) return false;
      if (mine.compareDocumentPosition(other) & FOLLOWING) return true;
      for (let at = other.nextElementSibling; at && at !== mine; at = at.nextElementSibling) {
        if (at.localName === other.localName) return true;
      }
      return false;
    });
  };

  const places = wanted.map((one) => {
    let around = one.parentElement;
    while (around && !shows(around)) around = around.parentElement;
    return { one, around };
  }).filter(({ around }) => around);
  // The smallest: one that contains another is not.
  const fitting = places.filter(({ one, around }) => !isApart(one, around)
    && !places.some((other) => other.around !== around && around.contains(other.around))).map(({ one }) => one);
  if (fitting.length === 1) return { meant: fitting[0] };
  const problem = `exactly one visible element that matches ${what} must be in the entry that shows ${text}, but there are `
    + `${fitting.length}.`;
  if (fitting.length > 1) return { problem: `${problem} Name more of the text of the entry, or use a selector that fits only one` };

  /** The smallest elements that show the text. @param {any} one @returns {any[]} */
  const deepest = (one) => {
    const inside = [...one.children].filter((child) => child.getClientRects().length > 0 && shows(child));
    return inside.length === 0 ? [one] : inside.flatMap(deepest);
  };
  // Those nearest to the elements, not every place of a long page.
  let near = wanted[0];
  while (near.parentElement && !(shows(near) && wanted.every((one) => near.contains(one)))) near = near.parentElement;
  const entries = new Set(deepest(near).map((one) => {
    let entry = one;
    while (entry.parentElement && !wanted.some((button) => entry.parentElement.contains(button))) entry = entry.parentElement;
    return entry;
  }));
  const where = [...entries].slice(0, 3).map((/** @type {any} */ one) => `${name(one)} ${quote(textOf(one).slice(0, 80))}`);
  return { problem: `${problem} ${wanted.length} in other entries cannot be meant. The text stands in ${where.join(' and in ')}, `
    + 'without such an element of its own. If the page is wrong, give that entry its button; if the button belongs to it, '
    + 'put the text and the button into one element of their own, such as an <li>' };
}
