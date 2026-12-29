import { component$, useSignal, useVisibleTask$ } from '@builder.io/qwik';
import { initMindWaves } from '../animations/mind-waves';
import { BannerImage } from '../components/site-image';
import { PageView } from '../components/site-shell';
import { sitePageHead } from '../content/site-page-head';

export default component$(() => {
  const artWrap = useSignal<HTMLElement>();
  const artCanvas = useSignal<HTMLCanvasElement>();

  useVisibleTask$(({ cleanup }) => {
    if (!artWrap.value || !artCanvas.value) return;
    cleanup(initMindWaves(artCanvas.value, artWrap.value));
  }, { strategy: 'intersection-observer' });

  return (
    <PageView path="/">
    <main id="main-page" class="">
      <div class="mind-art-wrap" ref={artWrap} aria-hidden="true">
        <canvas id="mind-art-canvas" ref={artCanvas}></canvas>
      </div>
      <div class="section-wrap">
        <section id="mind" class="sticky-section">
          <div class="mind-heading-row">
            <h1 class="mind-headline">
              <span class="word-enter">Enter</span>
              <span class="word-sens">Sen's</span>
              <span class="word-mind">Mind</span>
            </h1>
            <a class="mind-about-link" href="/about-me/" aria-label="About Me">
              <img src="/assets/site_icons/Site_icon.svg" alt="" width={72} height={72} decoding="async" />
              <span aria-hidden="true">About me</span>
            </a>
          </div>
          <p class="mind-bio">
          I'm a 19-year-old student of Computer Science, a self-taught graphic
          designer, and a hobbyist writer. I like to build and create meaningful
          stuff that contributes to the mundane, everyday lives of people.
        </p>
          <a href="#vlog" class="scroll-cue" aria-label="Scroll to Featured Posts"><span class="scroll-cue-label">scroll</span><span class="scroll-cue-line"></span></a>
        </section>
      </div>
      <div class="section-wrap">
        <section id="vlog" class="sticky-section">
          <div class="vlog-inner">
            <p class="vlog-label">Featured Posts</p>
            <div class="cards-grid">
              <a class="card" href="/posts/visual-identity-license-v1/" data-desc="A license for protecting brand identity in open-source projects — keep your visual identity yours while your code stays free.">
                <BannerImage banner="license" layout="featured" alt="Visual Identity License v1" />
                <span class="card-tag">License</span>
                <h3 class="card-title">Visual Identity License v1</h3>
              </a>
              <a class="card" href="/posts/literature-is-not-data/" data-desc="An essay on human narrative, abstraction, and the fundamental role of literature beyond just being data.">
                <BannerImage banner="literature" layout="featured" alt="Literature is not just Data!" />
                <span class="card-tag">Essay</span>
                <h3 class="card-title">Literature is not just Data!</h3>
              </a>
              <a class="card" href="/posts/everyday-another-chance/" data-desc="A simple sentence. A core principle. On difficulty, hope, and what it means to try again.">
                <BannerImage banner="everyday" layout="featured" alt="Everyday Another Chance" />
                <span class="card-tag">Essay</span>
                <h3 class="card-title">Everyday Another Chance</h3>
              </a>
            </div>
          </div>
        </section>
      </div>
    </main>
    </PageView>
  );
});

export const head = sitePageHead(
  '/',
  "xensenx",
  "Sen's corner of the internet. Computer Science student, graphic designer, hobbyist writer. Building meaningful things.",
);
