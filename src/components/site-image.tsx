import { avatar, banners } from '../content/delivery-images.generated';

const sizes = {
  article: '(max-width: 760px) min(418px, calc(100vw - 49px)), 418px',
  featured: '(max-width: 760px) min(calc(82vw - 2px), 318px), min(353px, calc((100vw - 101px) / 3))',
  listing: '(max-width: 520px) calc((100vw - 61px) / 2), (max-width: 760px) calc((100vw - 63px) / 2), min(346px, calc((100vw - 105px) / 3))',
};

export function BannerImage(props: {
  banner: keyof typeof banners;
  layout: keyof typeof sizes;
  alt: string;
  first?: boolean;
}) {
  const hero = props.layout === 'article';
  return <img {...banners[props.banner]} sizes={sizes[props.layout]} alt={props.alt}
    loading={hero || props.first ? 'eager' : 'lazy'} fetchPriority={hero ? 'high' : undefined} decoding="async" />;
}

export function AboutImage(props: { icon?: boolean; alt: string }) {
  return <img {...avatar} alt={props.alt} class={props.icon ? 'about-page-icon' : undefined}
    sizes={props.icon ? '(max-width: 685px) 45px, (max-width: 984px) 6.5vw, 64px' : '(max-width: 520px) min(34vw, 150px), 210px'}
    loading={props.icon ? 'eager' : 'lazy'} decoding="async" />;
}
