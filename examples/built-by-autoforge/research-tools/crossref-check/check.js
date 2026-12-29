import { getJson, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { findDoi } from '../lib/doi.js';

export async function check({ id, url } = {}) {
  const doi = findDoi(id) || findDoi(url);
  if (!doi) {
    return {
      state: 'unclear',
      note: 'There is no DOI.'
    };
  }

  const queryUrl = new URL('https://api.crossref.org/works');
  queryUrl.searchParams.set('filter', `doi:${doi}`);
  queryUrl.searchParams.set('select', 'DOI,title,issued,URL,updated-by');

  const answer = await getJson(queryUrl);

  if (answer.status !== 'ok') {
    throw new SourceError(`Crossref: status is not ok (${answer.status})`);
  }

  const items = answer.message?.items;
  if (!Array.isArray(items)) {
    throw new SourceError('Crossref: message items list is missing');
  }

  if (items.length === 0) {
    return {
      state: 'missing',
      note: 'Crossref does not know this DOI, and another register may.'
    };
  }

  const work = items[0];

  const titleArray = work.title;
  let title = '';
  if (Array.isArray(titleArray) && titleArray.length > 0) {
    title = textOf(titleArray[0]);
  }

  const workUrl = work.URL;

  let date = '';
  const dateParts = work.issued?.['date-parts']?.[0];
  if (Array.isArray(dateParts) && dateParts.length > 0 && dateParts[0] !== null) {
    const [year, month, day] = dateParts;
    if (year !== undefined && year !== null) {
      date = String(year);
      if (month !== undefined && month !== null) {
        date += `-${String(month).padStart(2, '0')}`;
        if (day !== undefined && day !== null) {
          date += `-${String(day).padStart(2, '0')}`;
        }
      }
    }
  }

  const updatedBy = work['updated-by'];
  let withdrawalNotice = null;

  if (Array.isArray(updatedBy)) {
    for (const notice of updatedBy) {
      const type = notice.type;
      if (type === 'retraction' || type === 'withdrawal' || type === 'removal') {
        withdrawalNotice = notice;
        break;
      }
    }
  }

  if (withdrawalNotice) {
    const label = textOf(withdrawalNotice.label) || 'Retraction';
    let noticeDate = '';
    const dateTime = withdrawalNotice.updated?.['date-time'];
    if (dateTime) {
      noticeDate = dateTime.substring(0, 10);
    }
    const note = noticeDate ? `${label} ${noticeDate}` : label;

    return {
      state: 'withdrawn',
      title,
      url: workUrl,
      date,
      note
    };
  }

  return {
    state: 'found',
    title,
    url: workUrl,
    date
  };
}
