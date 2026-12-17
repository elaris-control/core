'use strict';

const globals = require('globals');

const baseRules = {
  'no-undef': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-unreachable': 'error',
  'no-const-assign': 'error',
  'no-redeclare': 'error',
  'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' }],
};

// Frontend files are plain scripts sharing globals across <script> tags (no bundler).
// Declare the known app-level symbols so no-undef still catches typos in new names.
const publicAppGlobals = [
  '$', '_apMode', 'activeCat', 'activeTab', 'api', 'apIsI2cType', 'apResetFlashUI', 'apShowDoneState',
  'apTermLine', 'boards', 'buildPayload', 'buildYamlPreview', 'canEngineerUI',
  'captureDomMappings', 'checkSetup', 'closeEspPanels', 'collectCurrentWizardMappings',
  'collectEntities', 'currentStep', 'defs', 'editingId', 'ELARIS_THEME', 'escapeHTML',
  'escHtml', 'esphomeClientId', 'extractLiveNumber', 'flashing', 'flashReviewModeText',
  'formatActionLabel', 'formatReasonLabel', 'generatedYaml', 'goStep', 'humanEspError',
  'initEspFlowChooser', 'installerContextUrl', 'installerDevices', 'installerDevicesRaw',
  'instances', 'ioFriendlyLabel', 'ioLabelById', 'lastValidation', 'loadInstallerDevices',
  'loadInstances', 'loadNativeImportLookups', 'loadPinnedPagesWidget', 'loadSavedConfigs',
  'loadSummaryCards', 'mapZoneFilter', 'MODULE_META', 'MODULE_META_BY_ID', 'ModuleRegistry',
  'moduleCategoryMeta', 'moduleDefCategory', 'moduleSettingsEndpoint', 'nativeImportEnsureRows',
  'nativeRefreshCommandPanel', 'nativeRenderStateBrowser', 'onBoardChange',
  'onEsphomeDoneFromUseMyYaml', 'onFlashModeChange', 'onNetChange',
  'optimisticUpdateInstallerDevice', 'orderedModuleCategories', 'pad2',
  'plSelectSensor', 'populateBoards', 'populatePorts', 'presets', 'profileManagerRefresh',
  'refreshIOFilterSelects', 'refreshPorts', 'registerModule', 'renderBadge', 'renderCatTabs',
  'renderDefs', 'renderDimmingLighting', 'renderEspModeBanner', 'renderFlashReviewSummary',
  'renderInstanceCard', 'renderInstances', 'renderNativeImportRows', 'renderThermostatWizard',
  'renderWizardInputs', 'rerenderInstance',
  'resetFlashUI', 'ruleIOQuery', 'ruleLastTestContext', 'ruleLiveValues', 'ruleTestClock',
  'ruleTestValues', 'ruleTestWeekday', 'ruleZoneFilter', 'runCommissioningCheck', 'saveSP',
  'selectedDef', 'setFlashButtonState', 'setModuleCategory', 'setupTermLine', 'siteId', 'siteIO',
  'summarizeInstanceLive', 'summaryPill', 'switchModulesTab', 'syncModulesUrl', 'termLine',
  'thermostatVisibleZones', 'toast',
  'toggleTheme', 'toggleUseMyYaml', 'umyParse', 'updateBoardSelectionUX', 'updateSafeName',
  'updateStep1UI', 'W',
];

function readonly(names) {
  return Object.fromEntries(names.map((name) => [name, 'readonly']));
}

module.exports = [
  {
    ignores: ['node_modules/**', 'data/**', 'coverage/**', 'logs/**', 'docs/superpowers/**'],
  },
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node, ...globals.es2021 },
    },
    rules: baseRules,
  },
  {
    files: ['tests/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.es2021,
        describe: 'readonly',
        it: 'readonly',
        test: 'readonly',
        expect: 'readonly',
        vi: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
        beforeAll: 'readonly',
        afterAll: 'readonly',
      },
    },
  },
  {
    files: ['vitest.config.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.node, ...globals.es2021 },
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, ...globals.es2021, ...readonly(publicAppGlobals) },
    },
    rules: {
      ...baseRules,
      'no-unused-vars': 'off',
      'no-redeclare': 'off',
    },
  },
];
