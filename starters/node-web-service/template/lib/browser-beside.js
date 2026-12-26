// @ts-check
/**
 * The part of lib/browser-in-page.js that finds the one element in the same entry as a text, for `click` with `beside`.
 * It is sent into the page as text as well, so it can use nothing from outside of itself.
 */

/**
 * The parts of one entry belong together: in a list item, a table row, an article or another repeated element, what
 * stands beside the text is meant, whatever the parts look like. What stands in the entry of something else never is.
 * @param {object} given
 * @param {any[]} given.wanted the visible elements that could be meant
 * @param {string} given.text
 * @param {(node: any, text: string) => boolean} given.shows
 * @param {(node: any) => string} given.textOf
 * @returns {any[]} those in the smallest part of the page that shows the text too; exactly one is what a test needs
 */
export function besideText({ wanted, text, shows, textOf }) {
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

  /** Whether two parts that look alike are parts of one entry, and not two entries.
   * @param {any} around the smallest element with both @param {any} mine @param {any} other */
  const areParts = (around, mine, other) => {
    const entry = around.closest('li, tr, article');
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
      && ![...around.querySelectorAll('li, tr, article')].some((one) => shows(one, text));
    let mine = button;
    for (let at = button; at !== around; at = at.parentElement) {
      // One without a text of its own is a place for a button.
      if (isEntry(at) && ownText(at) !== '' && !(heads && at.localName !== around.localName)) return true;
      mine = at;
    }
    const others = [...around.children].filter((one) => one !== mine && shows(one, text));
    return others.length > 0 && others.every((other) => {
      if (/^(?:td|th)$/.test(mine.localName)) return false; // cells of one row
      // An entry inside of an entry of the same kind, such as the answer to a comment, is one of its own.
      const inner = around.localName === 'li' || around.localName === 'article' ? around.localName : null;
      if (inner && [other, ...other.querySelectorAll(inner)].some((one) => one.localName === inner && shows(one, text))) {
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
    while (around && !shows(around, text)) around = around.parentElement;
    return { one, around };
  }).filter(({ around }) => around);
  // The smallest: one that contains another is not.
  return places.filter(({ one, around }) => !isApart(one, around)
    && !places.some((other) => other.around !== around && around.contains(other.around))).map(({ one }) => one);
}
