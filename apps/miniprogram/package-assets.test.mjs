import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = dirname(fileURLToPath(import.meta.url));
const sourceRoot = join(appRoot, 'src');
const avatarPackPath = 'assets/mini-program-avatar-helin.png';
const testSuffixes = ['.test.ts', '.spec.ts', '.test.js', '.spec.js'];
const expectedIgnoreRules = [
  { type: 'file', value: avatarPackPath },
  ...testSuffixes.map((value) => ({ type: 'suffix', value })),
];

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(absolutePath) : [absolutePath];
  });
}

function matchesIgnoreRule(sourceRelativePath, rule) {
  const normalizedPath = sourceRelativePath.toLowerCase();
  const normalizedValue = rule.value.toLowerCase();
  if (rule.type === 'file') return normalizedPath === normalizedValue;
  if (rule.type === 'suffix') return normalizedPath.endsWith(normalizedValue);
  throw new Error(`Unsupported pack ignore rule in test contract: ${rule.type}`);
}

describe('mini-program upload package assets', () => {
  it('uses three tabs and keeps the legacy category route registered as a page', () => {
    const appConfig = JSON.parse(readFileSync(join(sourceRoot, 'app.json'), 'utf8'));
    expect(appConfig.tabBar.list.map((item) => item.pagePath)).toEqual([
      'pages/home/index', 'pages/cart/index', 'pages/profile/index',
    ]);
    expect(appConfig.pages).toContain('pages/category/index');
  });
  it('excludes only the pending avatar and test sources, keeping the upload source below 1.2 MiB', () => {
    const projectConfig = JSON.parse(readFileSync(join(appRoot, 'project.config.json'), 'utf8'));
    const files = sourceFiles(sourceRoot);
    const relativeFiles = files.map((file) => relative(sourceRoot, file));
    const isIgnored = (file) => expectedIgnoreRules.some((rule) => matchesIgnoreRule(file, rule));
    const discoveredTests = relativeFiles.filter((file) => /\.(?:test|spec)\.(?:ts|js)$/i.test(file));
    const runtimeFiles = relativeFiles.filter(
      (file) => file !== avatarPackPath && !/\.(?:test|spec)\.(?:ts|js)$/i.test(file),
    );

    expect(projectConfig.miniprogramRoot).toBe('src/');
    expect(projectConfig.packOptions.ignore).toEqual(expectedIgnoreRules);
    expect(discoveredTests.length).toBeGreaterThan(0);
    expect(discoveredTests.every(isIgnored)).toBe(true);
    expect(runtimeFiles.some(isIgnored)).toBe(false);
    expect(['utils/example.test.js', 'utils/example.spec.js'].every(isIgnored)).toBe(true);

    const uploadSourceBytes = files.reduce((total, file) => {
      const sourceRelativePath = relative(sourceRoot, file);
      return isIgnored(sourceRelativePath) ? total : total + statSync(file).size;
    }, 0);
    expect(uploadSourceBytes).toBeLessThanOrEqual(Math.floor(1.2 * 1024 * 1024));
  });

  it('uses optimized home artwork while preserving transparent category icons', () => {
    const homeMarkup = readFileSync(join(sourceRoot, 'pages/home/index.wxml'), 'utf8');
    const largeArtwork = ['hero-sorghum-field.jpg'];
    const categoryIcons = [
      'category-icon-all.png',
      'category-icon-basket.png',
      'category-icon-leaf.png',
      'category-icon-grain.png',
      'category-icon-beans.png',
      'category-icon-ready-food.png',
      'category-icon-seasoning.png',
      'category-icon-fruit.png',
      'category-icon-tools.png',
    ];

    for (const filename of largeArtwork) {
      expect(homeMarkup).toContain(`/assets/${filename}`);
      expect(statSync(join(sourceRoot, 'assets', filename)).size).toBeLessThan(150 * 1024);
    }
    // The approved redesign removes the decorative gate from the homepage.
    expect(homeMarkup).not.toContain('/assets/header-gate-ink.');
    expect(homeMarkup).not.toContain('/assets/hero-sorghum-field.png');

    for (const filename of categoryIcons) {
      const assetPath = join(sourceRoot, 'assets', filename);
      const asset = readFileSync(assetPath);
      expect(statSync(assetPath).size).toBeLessThan(20 * 1024);
      expect(asset.readUInt32BE(16)).toBe(120);
      expect(asset.readUInt32BE(20)).toBe(120);
    }
  });

  it('renders uploaded product images without cropping and does not invent pickup-point photos', () => {
    const homeMarkup = readFileSync(join(sourceRoot, 'pages/home/index.wxml'), 'utf8');
    const productImageStyles = readFileSync(join(sourceRoot, 'components/product-image/index.wxss'), 'utf8');
    const categoryMarkup = readFileSync(join(sourceRoot, 'pages/category/index.wxml'), 'utf8');
    const detailMarkup = readFileSync(join(sourceRoot, 'pages/campaign/detail.wxml'), 'utf8');

    expect(homeMarkup).toContain('wx:else class="product-photo product-photo--single"');
    expect(homeMarkup).toContain('src="{{product.imageUrls[0]}}"');
    expect(homeMarkup).toContain('class="ui-view home"');
    expect(homeMarkup).not.toContain('auto-aspect="{{true}}" image-mode="aspectFit" style="height:auto"');
    const homeSections = [
      'class="pickup-card"', 'class="home-promo"', 'class="home-banner"', 'wx:else class="origin-story"',
      'class="feature-info"', '{{heroCampaign.title}}', '{{countdownText}}', "{{heroCampaign.arrivalText ? '预计到货 ' + heroCampaign.arrivalText : '到货时间待定'}}",
      '<subscription-reminder class="home-reminder" compact', 'class="category-grid"', 'class="home-search"',
      'class="campaign-list"', 'class="ui-text product-card__sku"', '{{product.priceText}}',
    ];
    let previousSection = -1;
    for (const section of homeSections) {
      const position = homeMarkup.indexOf(section);
      expect(position, section).toBeGreaterThanOrEqual(0);
      expect(position, section).toBeGreaterThan(previousSection);
      previousSection = position;
    }
    expect(homeMarkup.match(/class="(?:home-banner|origin-story)"/g)).toHaveLength(2);
    expect(homeMarkup).toContain('wx:if="{{!heroCampaign || campaign.id !== heroCampaign.id}}" class="campaign-group__schedule"');
    expect(homeMarkup).not.toContain('{{campaign.progressHint}}');
    expect(homeMarkup).toContain("{{campaign.arrivalText ? '预计到货 ' + campaign.arrivalText : '到货时间待定'}}");
    expect(homeMarkup).not.toMatch(/正在团购|本期商品统一结算/);
    expect(homeMarkup).not.toContain('wx:for="{{item.imageUrls}}"');
    expect(detailMarkup).toContain('wx:for="{{gallery}}"');
    expect(homeMarkup).toContain('image-mode="aspectFit"');
    expect(productImageStyles).toContain('.product-image--auto-aspect { height: auto; }');
    expect(categoryMarkup).toContain('image-mode="aspectFit"');
    expect(detailMarkup).toContain('image-mode="aspectFit"');
    expect(detailMarkup).toContain("pickupPoint.photoUrl || ''");
    expect(detailMarkup).toContain('mode="widthFix"');
    expect(detailMarkup).not.toContain('/assets/pickup-point.jpg');
  });

  it('shows only the cover on the home card and reserves space for long prices', () => {
    const homeMarkup = readFileSync(join(sourceRoot, 'pages/home/index.wxml'), 'utf8');
    const homeStyles = readFileSync(join(sourceRoot, 'pages/home/index.wxss'), 'utf8');

    expect(homeMarkup).toContain('wx:if="{{product.imageUrls.length > 1}}" class="product-photo__count"');
    expect(homeStyles).toContain('.product-photo--single{position:relative;height:auto;aspect-ratio:auto}');
    expect(homeStyles).toContain('.product-card__price-copy{display:flex;flex:1;min-width:0;flex-direction:column;align-items:flex-start}');
    expect(homeStyles).toContain('overflow-wrap:anywhere');
  });
  it('keeps the compact component state and the real product gallery on native elements', () => {
    const reminderStyles = readFileSync(join(sourceRoot, 'components/subscription-reminder/index.wxss'), 'utf8');
    const reminderMarkup = readFileSync(join(sourceRoot, 'components/subscription-reminder/index.wxml'), 'utf8');
    const detailMarkup = readFileSync(join(sourceRoot, 'pages/campaign/detail.wxml'), 'utf8');
    const checkoutMarkup = readFileSync(join(sourceRoot, 'pages/checkout/index.wxml'), 'utf8');
    expect(reminderStyles).toContain('.reminder__button--disabled');
    expect(reminderStyles).not.toContain('[disabled]');
    expect(reminderMarkup).toContain('disabled="{{busy || loading || !configured}}"');
    expect(detailMarkup).toContain('wx:else src="" label="暂无商品图片"');
    expect(checkoutMarkup).toContain('{{pickupPoint.address}}');
    expect(checkoutMarkup).toContain('{{deliveryNote}}');
    expect(checkoutMarkup).toContain('未付款时，取消会关闭整批订单。');
    for (const markup of [checkoutMarkup, detailMarkup]) {
      expect(markup).toContain('付款后不能自助取消或退款');
      expect(markup).toContain('实际领取或确认送达后 24 小时内可申请品质售后');
    }
    const order = readFileSync(join(sourceRoot, 'pages/order-detail/index.wxml'), 'utf8');
    expect(order).not.toContain('申请取消订单');
    expect(order).toContain('open-type="contact"');
  });
});
