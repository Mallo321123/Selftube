import { describe, expect, it } from 'vitest';
import { aiFromNextResponse, classifyHowMade, titleLooksAi } from './ai.js';

const section = (header: string, body: string, answer: string) => ({
  howThisWasMadeSectionViewModel: {
    sectionTitle: { content: 'Wie wurde dieser Inhalt erstellt?' },
    bodyHeader: { content: header },
    bodyText: {
      content: `${body} Weitere Informationen`,
      commandRuns: [{ onTap: { innertubeCommand: { urlEndpoint: { url: `//support.google.com/youtube/answer/${answer}?hl=de` } } } }],
    },
  },
});

// shape taken from a real /next response
const nextWith = (s: object) => ({ engagementPanels: [{ content: { structuredDescriptionContentRenderer: { items: [{ foo: 1 }, s] } } }] });

describe('AI disclosure', () => {
  it('detects the "Mit KI erstellt" section', () => {
    const r = aiFromNextResponse(nextWith(section('Mit KI erstellt', 'Audioinhalte oder visuelle Inhalte wurden verändert oder vollständig mithilfe von KI generiert.', '15447836')));
    expect(r).toEqual({ ai: true, header: 'Mit KI erstellt', body: 'Audioinhalte oder visuelle Inhalte wurden verändert oder vollständig mithilfe von KI generiert.' });
  });

  it('ignores the auto-dubbing notice that uses the same section', () => {
    expect(aiFromNextResponse(nextWith(section('Automatisch synchronisiert', 'Audiotracks für einige Sprachen wurden automatisch erstellt.', '15569972'))).ai).toBe(false);
    expect(aiFromNextResponse({ contents: {} }).ai).toBe(false);
  });

  it('works in other UI languages via the help link', () => {
    expect(classifyHowMade('Contenu créé avec l’IA', '…', '"//support.google.com/youtube/answer/15447836?hl=fr"')).toBe(true);
    expect(classifyHowMade('Altered or synthetic content', 'Sound or visuals were significantly edited or digitally generated.', '')).toBe(true);
  });
});

describe('title hints', () => {
  it('catches explicit AI markers only', () => {
    expect(titleLooksAi('Epic Cat Movie #aiart #shorts')).toBe(true);
    expect(titleLooksAi('Sora Trailer – made with AI')).toBe(true);
    expect(titleLooksAi('KI-generiert: Der Weihnachtssong')).toBe(true);
    expect(titleLooksAi('How AI chips work')).toBe(false);
    expect(titleLooksAi('How to Make AI Music Videos Better than 99% of Creators')).toBe(false);
    expect(titleLooksAi('Was kann KI wirklich?')).toBe(false);
    expect(titleLooksAi('Kaiser Wilhelm Doku')).toBe(false);
  });
});
