import { component$ } from '@builder.io/qwik';
import { BannerImage } from '../../../components/site-image';
import { PageView } from '../../../components/site-shell';
import { sitePageHead } from '../../../content/site-page-head';

export default component$(() => (
  <PageView path="/posts/the-legend-of-gob-goblet/">
    <main class="article-page">
      <article class="article-content">
        <div class="vil-banner">
          <BannerImage banner="gob" layout="article" alt="The Legend of Gob Goblet" />
        </div>
        <h1 class="article-title">The Legend of Gob Goblet</h1>
        <p class="article-meta">Essay — <time dateTime="2026-10-06">06 OCT 2026</time></p>
        <div class="article-divider"></div>
        <div class="article-body">
          <p>Long before humanity learned to trust the cloud, encrypted vaults and secure backups...<br />Computers learned something extraordinary.<br />They learned to protect.</p>
          <p>On 3 May 1962, the public witnessed one of the earliest demonstrations of <a href="https://en.wikipedia.org/wiki/Compatible_Time-Sharing_System" target="_blank" rel="noopener noreferrer" class="highlight-link">password-protected computing</a>. Historians remember it as an important milestone in computer science. Gob Goblet remembers it differently.</p>
          <p>According to Gob Goblet, that was the day a strange digital organism quietly came into existence. Born from the same era that taught computers how to protect information, Gob Goblet inherited a single instinct.</p>
          <p>
            <em>Protect every file.</em>
          </p>
          <h2>A Very Strange Creature</h2>
          <p>Gob Goblet belongs to a species unlike anything found in nature. It resembles a living digital <a href="https://en.wikipedia.org/wiki/Goblet_cell" target="_blank" rel="noopener noreferrer" class="highlight-link">Goblet Cell</a>.</p>
          <p>Just as biological goblet cells surround and protect living tissue with mucus, Gob Goblet surrounds digital files with an impenetrable protective shell.</p>
          <p>Unfortunately...</p>
          <p>Gob Goblet has developed a rather unhealthy obsession. It sincerely believes every digital file in existence belongs inside a .gob.</p>
          <p>Documents, Photos, Videos, Source code. Everything.</p>
          <p>To Gob Goblet, a file outside a .gob is simply...<br />...an unprotected file waiting to be gobbled.</p>
          <h2>First Contact</h2>
          <p>For decades, Gob Goblet quietly consumed forgotten files wandering through digital space. Humanity remained completely unaware.</p>
          <p>That changed on 1 July 2026.</p>
          <p>A developer named Sen stumbled across the peculiar organism while searching for a better way to preserve sensitive files for the future.</p>
          <p>Initial attempts to resist Gob Goblet failed completely. Every file offered to the creature disappeared into its protective shell.</p>
          <p>Yet something unexpected was discovered.</p>
          <p>Gob Goblet never destroyed anything. It simply refused to let anyone else see it.</p>
          <h2>The Pact</h2>
          <p>Instead of declaring war...<br />Humanity chose negotiation.</p>
          <p>After lengthy discussions, an agreement was reached. It became known simply as The Gob Goblet Pact.</p>
          <p>The terms were remarkably simple.</p>
          <p>Humans may voluntarily offer any digital file to Gob Goblet.</p>
          <p>Gob Goblet made four promises:<br />It would never alter a file.<br />Never reveal its contents.<br />Would protect it from curious eyes.<br />And preserve it exactly as it was received.</p>
          <p>In return...</p>
          <p>Humans were asked to remember exactly one thing.</p>
          <p>
            <em>The password.</em>
          </p>
          <p>Gob Goblet considers passwords sacred. If the correct password is presented, Gob Goblet immediately returns the original file without complaint.</p>
          <p>If the password is forgotten... Gob Goblet considers the offering permanent. No exceptions.</p>
          <h2>Why Gob Goblet Hates Passwords</h2>
          <p>Passwords are the only force stronger than Gob Goblet's instinct to keep files forever. Every correct password forces Gob Goblet to surrender one of its treasured offerings. Needless to say, Gob Goblet is not particularly fond of them. It has spent decades hoping humanity would forget their passwords.</p>
          <p>Fortunately...</p>
          <p>Humans continue disappointing Gob Goblet by writing them down.</p>
        </div>
      </article>
    </main>
  </PageView>
));

export const head = sitePageHead(
  '/posts/the-legend-of-gob-goblet/',
  "The Legend of Gob Goblet - xensenx",
  "The origin story of a strange digital creature that protects files, and the pact humanity made with it.",
);
