// About: what the site is, how statuses work, data sources and licences.

import { api } from '../api.ts';
import { statusPill } from '../components.ts';
import { termsContent } from '../disclaimer.ts';
import { h } from '../dom.ts';
import { feedbackForm } from '../feedback.ts';
import type { AppCtx, Page } from '../main.ts';

const ext = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const WTW = () => ext('https://www.andyjacksonfund.org.uk/wheres-the-water/', "Where's the Water");

export function mountAbout(container: HTMLElement, ctx: AppCtx): Page {
  ctx.setTitle('About');

  // Only describe the chat assistant while it is switched on.
  const chat = h(
    'section',
    { hidden: !ctx.config()?.chat_enabled },
    h('h2', null, 'The chat assistant'),
    h('p', null, 'Ask River Guide answers questions using the same gauges, levels and forecasts as the rest of the site. It can be wrong. Treat its answers as a starting point and check the river page and a current guidebook before you go.'),
  );
  // How the outlook has done lately, filled in once it loads (left out if there isn't enough yet).
  const accuracy = h('p', { class: 'outlook-accuracy', hidden: true });
  api
    .outlookAccuracy()
    .then((a) => {
      const pct = (v: number) => `${Math.round(v * 100)}%`;
      const miss = a.median_miss < 0.01 ? 'under 1 cm' : `about ${Math.round(a.median_miss * 100)} cm`;
      accuracy.replaceChildren(
        `How it has done lately: over the last ${a.days} days, ${a.checked.toLocaleString('en-GB')} outlooks with numbers were checked against the peak that followed. ` +
        `Tomorrow’s peak landed inside the likely range on ${pct(a.inside)} of them, the typical miss was ${miss}, ` +
        `and the prediction was closer than "the same as today" on ${pct(a.beat_same)}. `,
        h('a', { href: '/accuracy' }, 'See how each gauge has done'),
        '.',
      );
      accuracy.hidden = false;
    })
    .catch(() => undefined);
  // Feedback form, while the Worker can raise issues.
  const fb = feedbackForm({ siteKey: () => ctx.config()?.turnstile_site_key ?? null, previousPath: ctx.previousPath });
  const feedback = h(
    'section',
    { id: 'feedback', hidden: !ctx.config()?.feedback_enabled },
    h('h2', null, 'Feedback and bugs'),
    h('p', null, 'Spotted something wrong, such as a level that doesn’t match the river, a missing section or a page that doesn’t work? Got an idea? Let us know.'),
    fb.el,
  );
  // Privacy: the chat line only while chat is on.
  const chatPrivacy = h(
    'li',
    { hidden: !ctx.config()?.chat_enabled },
    h('strong', null, 'Chat: '),
    'your messages are sent to Anthropic’s Claude to be answered, and the conversation is kept in your browser only until you close the tab. River Guide keeps a scrambled (hashed) form of your IP address and a count of your messages, for the daily limit, and deletes it after two days.',
  );
  const privacy = h(
    'section',
    { class: 'about-privacy', id: 'privacy' },
    h('h2', null, 'Privacy and cookies'),
    h('p', null, 'River Guide is a free, non-commercial site run by one person. It has no adverts, analytics or tracking, so there is no cookie banner: it only stores what is needed for things you choose to use.'),
    h('h3', null, 'Stored on your device'),
    h(
      'ul',
      null,
      h('li', null, h('strong', null, 'A device cookie, '), 'only once you report a river level, vote or flag a note: a random id, so each device makes one report per section per day and abuse can be blocked. It lasts a year.'),
      h('li', null, h('strong', null, 'Your settings: '), 'that you accepted the terms of use, light or dark theme, and your favourites. These stay in your browser and are never sent to River Guide.'),
      h('li', null, h('strong', null, 'An offline copy '), 'of the app and the last river levels you saw, so River Guide still opens with no signal.'),
    ),
    h('h3', null, 'What River Guide keeps'),
    h(
      'ul',
      null,
      h('li', null, h('strong', null, 'Reports and votes: '), 'what you submit, with your device id and a scrambled (hashed) form of your IP address, used to count each person once and to block abuse. Kept while the report is up. You can delete your own reports from the same device. For the daily limit, we keep a hashed IP address and a count of reports deleted that day until the next morning.'),
      h('li', null, h('strong', null, 'Feedback: '), 'your message, your email address if you give one, your browser type and screen size, the page you came from and a hashed IP address. We keep a hashed IP address and a count for the daily limit until the next morning. Feedback is kept privately on GitHub (servers in the US) and deleted within 12 months of being dealt with.'),
      chatPrivacy,
      h('li', null, h('strong', null, 'Server logs: '), 'Cloudflare, which hosts River Guide, logs requests, which can include IP addresses. The logs are deleted within a week.'),
    ),
    h('h3', null, 'Other services'),
    h(
      'p',
      null,
      'Maps are drawn by ',
      ext('https://osmfoundation.org/wiki/Privacy_Policy', 'OpenStreetMap'),
      ', which sees your IP address when the map loads. The quick automated check before your first report or vote, and before feedback, is Cloudflare Turnstile; it doesn’t run otherwise. Weather and river levels are fetched by River Guide’s server, so those services never see you.',
    ),
    h('h3', null, 'Your data'),
    h(
      'p',
      null,
      'To ask what River Guide holds about you, or to have it deleted, email ',
      h('a', { href: 'mailto:privacy@clydeford.net' }, 'privacy@clydeford.net'),
      ' or use the ',
      h('a', { href: '/about#feedback' }, 'feedback form'),
      '.',
    ),
  );
  const target = location.hash.slice(1);
  let scrolled = false;
  let scrollFrame = 0;
  const scrollToTarget = () => {
    if (scrolled || !target) return;
    const el = document.getElementById(target);
    if (!el || el.hidden) return;
    scrolled = true;
    scrollFrame = requestAnimationFrame(() => el.scrollIntoView());
  };
  const onConfig = () => {
    chat.hidden = !ctx.config()?.chat_enabled;
    chatPrivacy.hidden = !ctx.config()?.chat_enabled;
    feedback.hidden = !ctx.config()?.feedback_enabled;
    scrollToTarget();
  };
  document.addEventListener('rg:config', onConfig);

  container.append(
    h(
      'article',
      { class: 'wrap prose about' },
      h('h1', null, 'About River Guide'),
      h(
        'p',
        { class: 'lede' },
        'River Guide shows which Scottish whitewater sections are likely to be running. It combines live SEPA river gauges, levels set by paddlers, reports from people who have just paddled, scheduled dam releases and the weather forecast.',
      ),
      h('p', null, 'It is a planning aid for deciding where to look, not a substitute for looking. Levels and estimates can be wrong, and hazards such as trees, landslips and works change without notice. River Guide does not cover hazards, access or route details: check a current guidebook and local knowledge before you paddle. You are responsible for your own safety.'),

      h('h2', null, 'How statuses work'),
      h('p', null, 'Each section is linked to one or more SEPA gauges. Where a gauge has a paddling band (a level the section runs from, and a level where it gets too high), the latest reading puts the section into one of four states:'),
      h(
        'ul',
        { class: 'status-key' },
        h('li', null, statusPill('runnable'), ' The gauge is inside the paddling band.'),
        h('li', null, statusPill('low'), ' Below the level the section runs from.'),
        h('li', null, statusPill('high'), ' Above the level where it becomes too high, for its usual grade or at all.'),
        h('li', null, statusPill('unknown'), ' No band for this gauge, no gauge, or the reading is more than three hours old.'),
      ),
      h('p', null, 'Rising, falling and steady are SEPA’s own indicator for the gauge, or, when that isn’t current, the change since an hour earlier. River pages also show how often the current level is reached, from three years of SEPA readings.'),

      h('h2', null, 'Where the paddling bands come from'),
      h('p', null, 'Every river page says where its band came from. When a section has more than one, the first in this list wins:'),
      h(
        'dl',
        { class: 'basis-list' },
        h('dt', null, '1. Set manually'),
        h('dd', null, 'Set by hand for a section from local knowledge.'),
        h('dt', null, '2. Community reports'),
        h(
          'dd',
          null,
          'Paddlers report how a section was (too low, scrapy, good, pushy or too high), and the gauge level at that time is recorded. Once a section has at least 5 reports from 3 people on 2 different days, its band is set where the reports change from too low to runnable and from runnable to too high. Marked ',
          h('abbr', { class: 'est est-community', title: 'Thresholds set from community paddling reports' }, 'community'),
          ' in the list.',
        ),
        h('dt', null, "3. Paddler levels from Where's the Water"),
        h(
          'dd',
          null,
          'About 110 sections use levels that paddlers have set on ',
          WTW(),
          ': scrape, low, medium, high, very high and huge, each a level on a SEPA gauge. The list and river pages show which step a river is on now (for example "Medium"). Runnable means scrape to high. Very high and huge show as too high, on every section whose gauge has these levels, even where its band was set another way. (Where’s the Water itself only counts huge as too high: very high is big water for experienced paddlers.)',
        ),
        h('dt', null, '4. Estimates'),
        h(
          'dd',
          null,
          'For sections without any of the above, the band is an estimate: taken from guidebook levels where given, or worked out from how often that gauge reaches each level over three years of SEPA readings (matched to the guidebook’s wording, such as “needs a spate”), or from SEPA’s typical range if there is not enough history. Estimated statuses are shown with an outlined pill, such as ',
          statusPill('runnable', 'sm', true),
          ', instead of a solid one.',
        ),
      ),

      h('h2', null, 'Level outlook'),
      h(
        'p',
        null,
        "For about 175 gauges, river pages show where the level is likely to be tomorrow and the day after, with a likely range. It is worked out from that gauge's own history: on the most similar past days (similar level, similar rain that day and the next), how much did the river change? It uses the rain forecast for the gauge's location.",
      ),
      h(
        'p',
        null,
        'Each gauge was tested on every season of the last three years, a block at a time, on days the model had not seen. Only gauges where it clearly beat "tomorrow will be the same as today", and did no worse on wet days, get a prediction. Other gauges show just a direction (likely to rise, drop or stay about the same) from the current trend and the rain due. Those tests used the rain that actually fell, so a wrong rain forecast makes the prediction wrong too. Treat all of it as a rough guide: rain falling higher up a catchment may not be in the forecast for the gauge.',
      ),
      h(
        'p',
        null,
        'The outlook also learns as it goes. Every morning River Guide saves each gauge’s outlook, and once SEPA publishes the peaks the river actually reached, it checks them. After about five weeks of checks, a gauge whose predictions run high or low, or whose likely range is too narrow or too wide, is corrected, and a gauge whose predictions stop beating "the same as today" shows just a direction until they improve. If only the second day’s predictions fall short, that day’s figure is left out.',
      ),
      accuracy,

      h('h2', null, 'Dam releases and the Falls of Lora'),
      h(
        'p',
        null,
        'Some rivers run on hydro dam releases rather than rain. ',
        h('a', { href: '/releases' }, 'Dam releases'),
        ' lists every release in SSE’s freshet schedule, which SEPA publishes each year, with its start and end time and its size. Size is the release volume divided by its duration, so it is the average flow the release adds to the river (for the upper Tummel it includes the compensation flow). The schedule is checked daily. Releases can change or be cancelled, so check before travelling.',
      ),
      h(
        'p',
        null,
        'The ',
        h('a', { href: '/falls-of-lora' }, 'Falls of Lora'),
        ' run on the tide. River Guide predicts the tide at Oban from three years of SEPA’s Oban tide gauge readings (a harmonic tide model), then applies the ebb timings from ',
        ext('https://www.fallsoflora.info/', 'fallsoflora.info'),
        '. Ranges are scaled to match published tide tables, so "over 3.2 m" means the same as in a tide table. Tested on 90 days the model had not seen, predicted high and low water times were within 10 minutes half the time and within 30 minutes nine times in ten. Weather can raise or lower the tide by up to half a metre. Not for navigation.',
      ),

      h('h2', null, 'Community reports'),
      h(
        'p',
        null,
        'Reports are anonymous and public. A quick automated check runs the first time you report or vote from a device. Each report asks "Agree with this?": agreeing adds weight to it, and reports that more people disagree with than agree with, from 3 or more people, stop counting. Each device can make one report per section per day.',
      ),
      h(
        'p',
        null,
        "Keep notes to river conditions. Notes that several people report as inappropriate are hidden, and reports can be removed by the site's maintainer. Don't post personal information.",
      ),

      h('h2', null, 'Favourites'),
      h(
        'p',
        null,
        'Tap the star on a river to add it to your favourites, then use the Favourites filter on the river list or map. Favourites are saved in this browser on this device only: they are not sent to River Guide, and they won’t follow you to another phone or computer.',
      ),

      chat,

      feedback,

      h('h2', null, 'Data sources and licences'),
      h(
        'ul',
        { class: 'sources' },
        h('li', null, h('strong', null, 'Dam releases: '), 'SSE’s freshet schedule, as published by ', ext('https://beta.sepa.scot/topics/water/water-levels/hydropower-scheme-water-releases/', 'SEPA'), '. Tide predictions are fitted to SEPA’s Oban tide gauge.'),
        h('li', null, h('strong', null, 'River levels: '), ext('https://www.sepa.org.uk/environment/water/water-levels/', 'SEPA'), ' river level data, used under the ', ext('https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/', 'Open Government Licence v3.0'), '. Contains SEPA data © Scottish Environment Protection Agency and database right.'),
        h(
          'li',
          null,
          h('strong', null, 'Paddler levels, extra sections and backup release dates: '),
          WTW(),
          ' (Copyright Scottish Canoe Association; data maintained by Jonathan Riddell and contributors), used under ',
          ext('https://creativecommons.org/licenses/by-sa/4.0/', 'CC BY-SA 4.0'),
          '. River Guide adapts it: sections are matched to ours, levels are mapped onto our statuses, and some data is left out. Our adapted copy is shared under the same licence in the ',
          ext('https://github.com/sjohnston1972/riverguide/tree/main/data', 'River Guide repository'),
          ' (data/wtw-import.json).',
        ),
        h('li', null, h('strong', null, 'Other section details: '), 'section names, grades and level descriptions are compiled from paddling guidebook information.'),
        h('li', null, h('strong', null, 'Weather: '), ext('https://open-meteo.com/', 'Open-Meteo'), ', licensed under ', ext('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0'), '.'),
        h('li', null, h('strong', null, 'Weather icons: '), ext('https://github.com/basmilius/weather-icons', 'Meteocons'), ' by Bas Milius, MIT licence.'),
        h('li', null, h('strong', null, 'Maps: '), '© ', ext('https://www.openstreetmap.org/copyright', 'OpenStreetMap contributors'), ', data available under the Open Database Licence (ODbL).'),
      ),

      privacy,

      h('section', { class: 'about-terms', id: 'terms' }, h('h2', null, 'Terms of use'), termsContent()),
    ),
  );
  // Links such as the footer's /about#privacy: the app scrolls to the top after a page mounts, so jump after that.
  // /about#feedback is hidden until /api/config arrives, so onConfig retries once it is shown.
  scrollToTarget();
  return {
    destroy() {
      cancelAnimationFrame(scrollFrame);
      document.removeEventListener('rg:config', onConfig);
      fb.destroy();
    },
  };
}
