import { useState, useCallback, useMemo, useEffect, useRef } from 'react'
import './App.css'

// Template system
import { TEMPLATES, getTemplate, getDefaultValues, getTemplateIds, FIELD_TYPES } from './templates'
import { DotNetBlogTemplate } from './templates/DotNetBlogTemplate'
import { MicrosoftDeveloperBlogTemplate } from './templates/MicrosoftDeveloperBlogTemplate'
import { CommunityStandupTemplate } from './templates/CommunityStandupTemplate'
import { OnDotNetLiveTemplate } from './templates/OnDotNetLiveTemplate'
import { AzureDevelopersLiveTemplate } from './templates/AzureDevelopersLiveTemplate'
import { AzureDevelopersOnDemandTemplate } from './templates/AzureDevelopersOnDemandTemplate'

// Components
import { BackgroundField, TemplateSelector, ImageArrayField, ImageField, LogoArrayField, ThemeSelector } from './components'

// Hooks
import { useToast } from './hooks/useToast'
import { useExport } from './hooks/useExport'
import { loadPersistedSettings, persistSetting } from './hooks/usePersistedState'
import { parseResolution } from './utils/svgUtils'
import { STANDUP_NAME_BY_BACKGROUND, formatBackgroundLabel } from './utils/backgroundLabels'
import { parseUrlState, buildShareParams, buildShareUrl } from './utils/urlState'

// Auto-discover logos using Vite's import.meta.glob
const logoModules = import.meta.glob('../public/logos/*.{svg,png,jpg,jpeg,gif,webp}', { eager: true, query: '?url', import: 'default' })

const logoDisplayNames = {
  aspire: 'Aspire',
  azure: 'Microsoft Azure',
  copilot: 'GitHub Copilot',
  csharp: 'C#',
  'csharp-dev-kit': 'C# Dev Kit',
  dotnet: '.NET',
  javascript: 'JavaScript',
  'microsoft-foundry': 'Microsoft Foundry',
  'microsoft-foundry-agent-framework': 'Microsoft Foundry Agent Framework',
  nuget: 'NuGet',
  typescript: 'TypeScript',
  'visual-studio': 'Visual Studio',
  'visual-studio-code': 'Visual Studio Code',
}

const discoveredLogos = Object.entries(logoModules).map(([path, url]) => {
  const filename = path.split('/').pop()
  const name = filename.replace(/\.[^.]+$/, '')
  const displayName = logoDisplayNames[name.toLowerCase()] || name
    .split(/[-_]/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
  return {
    id: name.toLowerCase(),
    name: displayName,
    file: filename,
    url: url
  }
})

// Standup name (pill top line) keyed by background id. See ./utils/backgroundLabels.

// Auto-discover shared backgrounds from /public/backgrounds/
const sharedBackgroundModules = import.meta.glob('../public/backgrounds/*.{svg,png,jpg,jpeg,gif,webp}', { eager: true, query: '?url', import: 'default' })

const sharedBackgrounds = Object.entries(sharedBackgroundModules).map(([path, url]) => {
  const filename = path.split('/').pop()
  const name = filename.replace(/\.[^.]+$/, '')
  const displayName = formatBackgroundLabel(name)
  const variant = name.toLowerCase().includes('light') ? 'light' : 'dark'
  return {
    id: name.toLowerCase(),
    name: displayName,
    file: filename,
    url: url,
    variant: variant
  }
})

// Auto-discover template-specific backgrounds from /public/templates/{template-id}/backgrounds/
const templateBackgroundModules = import.meta.glob('../public/templates/*/backgrounds/*.{svg,png,jpg,jpeg,gif,webp}', { eager: true, query: '?url', import: 'default' })

// Group backgrounds by template ID
const templateSpecificBackgrounds = {}
Object.entries(templateBackgroundModules).forEach(([path, url]) => {
  // Path format: ../public/templates/{template-id}/backgrounds/{filename}
  const parts = path.split('/')
  const templateId = parts[parts.indexOf('templates') + 1]
  const filename = parts.pop()
  const name = filename.replace(/\.[^.]+$/, '')
  const displayName = formatBackgroundLabel(name)
  const variant = name.toLowerCase().includes('light') ? 'light' : 'dark'

  if (!templateSpecificBackgrounds[templateId]) {
    templateSpecificBackgrounds[templateId] = []
  }
  templateSpecificBackgrounds[templateId].push({
    id: name.toLowerCase(),
    name: displayName,
    file: filename,
    url: url,
    variant: variant
  })
})

// Combine template-specific backgrounds with shared backgrounds for each template
const templateBackgrounds = {}
Object.keys(templateSpecificBackgrounds).forEach(templateId => {
  templateBackgrounds[templateId] = [...templateSpecificBackgrounds[templateId], ...sharedBackgrounds]
})
// Ensure templates without specific backgrounds still get shared backgrounds
getTemplateIds().forEach(templateId => {
  if (!templateBackgrounds[templateId]) {
    templateBackgrounds[templateId] = [...sharedBackgrounds]
  }
})

// Template component mapping
const templateComponents = {
  'dotnet-blog': DotNetBlogTemplate,
  'microsoft-developer-blog': MicrosoftDeveloperBlogTemplate,
  'dotnet-community-standup': CommunityStandupTemplate,
  'on-dotnet-live': OnDotNetLiveTemplate,
  'azure-developers-live': AzureDevelopersLiveTemplate,
  'azure-developers-on-demand': AzureDevelopersOnDemandTemplate,
}

/**
 * Wrapper component that calls the template hook inside its own component boundary.
 * Using `key={selectedTemplateId}` on this component forces React to unmount/remount
 * when the template changes, avoiding Rules of Hooks violations.
 */
function TemplateRenderer({ templateId, values, selectedBackground, variant, resolution, onGenerateSvg, onTemplateReadiness }) {
  const TemplateComponent = templateComponents[templateId]
  const { generateSvg, isReady = true } = TemplateComponent({ values, selectedBackground, variant, resolution })

  // Keep parent's ref in sync with the latest onGenerateSvg
  const callbackRef = useRef(onGenerateSvg)
  useEffect(() => {
    callbackRef.current = onGenerateSvg
  }, [onGenerateSvg])
  useEffect(() => {
    callbackRef.current(generateSvg)
  }, [generateSvg])
  useEffect(() => {
    onTemplateReadiness(templateId, isReady)
  }, [templateId, isReady, onTemplateReadiness])

  const [previewWidth, previewHeight] = parseResolution(resolution)

  return (
    <div
      className="preview"
      style={{ '--preview-aspect': `${previewWidth} / ${previewHeight}` }}
      dangerouslySetInnerHTML={{ __html: generateSvg() }}
    />
  )
}

// Helper to find a background by ID from a backgrounds array
function findBackgroundById(backgrounds, id) {
  return backgrounds.find(bg => bg.id === id) || null
}

function pickRandomBackground(backgrounds) {
  if (!Array.isArray(backgrounds) || backgrounds.length === 0) return null
  return backgrounds[Math.floor(Math.random() * backgrounds.length)]
}

function getRenderFilename(title, format) {
  const safeTitle = (title || 'thumbnail')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'thumbnail'
  return `${safeTitle}.${format}`
}

function App() {
  // Load persisted settings on init
  const persistedSettings = useMemo(() => loadPersistedSettings(), [])
  const urlState = useMemo(() => parseUrlState(window.location.search, discoveredLogos), [])
  const renderMode = urlState.renderMode
  const [renderResult, setRenderResult] = useState(null)
  const persistedTemplateId = persistedSettings.templateId
  const initialTemplateId = urlState.hasTemplate
    ? urlState.templateId
    : persistedTemplateId && getTemplateIds().includes(persistedTemplateId)
      ? persistedTemplateId
      : getTemplateIds()[0]
  const initialRenderBackground = useMemo(() => {
    if (!renderMode) return null
    if (getTemplate(initialTemplateId)?.usesFixedBackground) return null
    return pickRandomBackground(templateBackgrounds[initialTemplateId] || [])
  }, [renderMode, initialTemplateId])

  // URL settings take precedence over localStorage when provided.
  const [selectedTemplateId, setSelectedTemplateId] = useState(initialTemplateId)
  const selectedTemplate = getTemplate(selectedTemplateId)

  // Template field values
  const [fieldValues, setFieldValues] = useState(() => {
    const values = urlState.hasFieldValues ? urlState.fieldValues : getDefaultValues(selectedTemplateId)
    const urlBackground = findBackgroundById(
      templateBackgrounds[selectedTemplateId] || [],
      urlState.backgroundId
    )
    let standupBackground = urlBackground
    if (
      renderMode
      && selectedTemplateId === 'dotnet-community-standup'
      && !standupBackground
    ) {
      standupBackground = initialRenderBackground
    }
    const standupName = standupBackground
      ? STANDUP_NAME_BY_BACKGROUND[standupBackground.id]
      : null

    if (standupName && !urlState.providedFields.includes('pillLine1')) {
      return { ...values, pillLine1: standupName }
    }

    return values
  })

  // Background and export settings - restore background from localStorage if available
  const backgrounds = useMemo(() => templateBackgrounds[selectedTemplateId] || [], [selectedTemplateId])
  const [selectedBackground, setSelectedBackground] = useState(() => {
    const urlBgId = urlState.backgroundId
    if (urlBgId) {
      const found = findBackgroundById(templateBackgrounds[selectedTemplateId] || [], urlBgId)
      if (found) return found
    }
    if (renderMode && !getTemplate(selectedTemplateId)?.usesFixedBackground) {
      const randomBackground = initialRenderBackground
      if (randomBackground) return randomBackground
    }
    const persistedBgId = persistedSettings.backgroundId
    const persistedTemplateId = persistedSettings.templateId
    // Only restore background if it's from the same template
    if (persistedBgId && persistedTemplateId === selectedTemplateId) {
      const bgList = templateBackgrounds[selectedTemplateId] || []
      const found = findBackgroundById(bgList, persistedBgId)
      if (found) return found
    }
    return backgrounds[0] || null
  })
  const [variant, setVariant] = useState(selectedBackground?.variant || 'dark')
  const [resolution, setResolution] = useState(() => urlState.resolution || persistedSettings.resolution || '1920x1080')
  const [exportFormat, setExportFormat] = useState(() => urlState.exportFormat || persistedSettings.exportFormat || 'jpg')

  // Persist settings when they change
  useEffect(() => {
    persistSetting('templateId', selectedTemplateId)
  }, [selectedTemplateId])

  useEffect(() => {
    if (selectedBackground && !selectedBackground.isUploaded) {
      persistSetting('backgroundId', selectedBackground.id)
    }
  }, [selectedBackground])

  useEffect(() => {
    persistSetting('resolution', resolution)
  }, [resolution])

  useEffect(() => {
    persistSetting('exportFormat', exportFormat)
  }, [exportFormat])

  // Toast notifications
  const { toast, showToast } = useToast()

  // Handle template change - update backgrounds
  const handleTemplateChangeWithBackgrounds = useCallback((newTemplateId) => {
    const newBackgrounds = templateBackgrounds[newTemplateId] || []
    // Try to find a previously used background for this template
    const persisted = loadPersistedSettings()
    let newBackground = null
    if (persisted[`backgroundId_${newTemplateId}`]) {
      newBackground = findBackgroundById(newBackgrounds, persisted[`backgroundId_${newTemplateId}`])
    }
    if (!newBackground && newBackgrounds.length > 0) {
      newBackground = newBackgrounds[0]
    }
    if (newBackground) {
      setSelectedBackground(newBackground)
      setVariant(newBackground.variant)
    }
    setSelectedTemplateId(newTemplateId)
    setFieldValues(getDefaultValues(newTemplateId))
  }, [])

  // Also persist per-template background when it changes
  useEffect(() => {
    if (selectedBackground && !selectedBackground.isUploaded) {
      persistSetting(`backgroundId_${selectedTemplateId}`, selectedBackground.id)
    }
  }, [selectedBackground, selectedTemplateId])

  // The handleTemplateChangeWithBackgrounds callback handles template changes

  // Handle field value change
  const handleFieldChange = useCallback((fieldId, value) => {
    setFieldValues(prev => ({ ...prev, [fieldId]: value }))
  }, [])

  // Get the template's generateSvg function via the TemplateRenderer wrapper
  const generateSvgRef = useRef(() => '')
  const setGenerateSvg = useCallback((fn) => { generateSvgRef.current = fn }, [])
  const generateSvg = useCallback(() => generateSvgRef.current(), [])
  const readyTemplateIdRef = useRef(null)
  const setTemplateReadiness = useCallback((templateId, isReady) => {
    if (isReady) readyTemplateIdRef.current = templateId
  }, [])

  // Export functionality
  const metadataQuery = buildShareParams({
    templateId: selectedTemplateId,
    backgroundId: selectedBackground?.isUploaded ? null : selectedBackground?.id,
    resolution,
    exportFormat,
    fieldValues,
  }).toString()
  const { exportRaster, exportSvg, exportPptx, copyToClipboard } = useExport(
    generateSvg,
    resolution,
    showToast,
    fieldValues.title || fieldValues.topic,
    metadataQuery
  )

  const renderStartedRef = useRef(false)
  useEffect(() => {
    if (!renderMode || renderStartedRef.current) return
    renderStartedRef.current = true

    const selectedBackgroundId = selectedBackground?.isUploaded ? null : selectedBackground?.id || null

    const setRenderStatus = (status, result = {}) => {
      const detail = {
        status,
        template: selectedTemplateId,
        background: selectedBackgroundId,
        resolution,
        format: exportFormat,
        ...result,
      }
      window.thumbnailGeneratorStatus = detail
      if (status === 'complete') window.thumbnailGeneratorResult = detail
      window.dispatchEvent(new CustomEvent('thumbnail-generator-status', { detail }))
    }

    const waitForReadySvg = async () => {
      if (document.fonts?.ready) await document.fonts.ready
      for (let attempt = 0; attempt < 300; attempt += 1) {
        if (readyTemplateIdRef.current === selectedTemplateId) return true
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return false
    }

    const runRender = async () => {
      setRenderStatus('rendering')
      const ready = await waitForReadySvg()
      if (!ready) {
        setRenderStatus('error')
        return
      }

      const blob = exportFormat === 'svg'
        ? await exportSvg()
        : await exportRaster(exportFormat)

      if (!blob) {
        setRenderStatus('error')
        return
      }

      const result = {
        imageUrl: URL.createObjectURL(blob),
        filename: getRenderFilename(fieldValues.title || fieldValues.topic, exportFormat),
        contentType: blob.type,
      }
      setRenderResult(result)
      setRenderStatus('complete', result)
    }

    runRender()
  }, [renderMode, selectedTemplateId, selectedBackground?.id, selectedBackground?.isUploaded, resolution, exportFormat, exportRaster, exportSvg, generateSvg, fieldValues.title, fieldValues.topic])

  const handleExportRaster = useCallback(() => {
    exportRaster(exportFormat)
  }, [exportRaster, exportFormat])

  // Copy a shareable link with querystring parameters set from the current form fields
  const handleCopyLink = useCallback(async () => {
    const shareUrl = buildShareUrl({
      templateId: selectedTemplateId,
      backgroundId: selectedBackground?.isUploaded ? null : selectedBackground?.id,
      resolution,
      exportFormat,
      fieldValues,
    })

    try {
      await navigator.clipboard.writeText(shareUrl)
      showToast('Link copied to clipboard!')
    } catch (err) {
      console.error('Copy link failed:', err)
      showToast('Failed to copy link.', 'error')
    }
  }, [selectedTemplateId, selectedBackground, resolution, exportFormat, fieldValues, showToast])

  // Render field based on type
  const renderField = (field) => {
    const value = fieldValues[field.id]

    // Check showWhen condition
    if (field.showWhen) {
      const conditionValue = fieldValues[field.showWhen.field]
      if (field.showWhen.notEquals && conditionValue === field.showWhen.notEquals) {
        return null
      }
      if (field.showWhen.equals && conditionValue !== field.showWhen.equals) {
        return null
      }
    }

    switch (field.type) {
      case FIELD_TYPES.TEXT:
        return (
          <div key={field.id} className="control-group">
            <label htmlFor={`field-${field.id}`}>{field.label}</label>
            <input
              type="text"
              id={`field-${field.id}`}
              value={value || ''}
              onChange={(e) => handleFieldChange(field.id, e.target.value)}
              placeholder={field.placeholder}
              maxLength={field.maxLength}
            />
            {field.helperText && <small className="helper-text">{field.helperText}</small>}
          </div>
        )

      case FIELD_TYPES.TEXTAREA:
        return (
          <div key={field.id} className="control-group">
            <div className="field-label">
              <label htmlFor={`field-${field.id}`}>{field.label}</label>
              {field.allowLineBreaks && (
                <span className="info-tooltip">
                  <button
                    type="button"
                    className="info-tooltip-trigger"
                    aria-describedby={`field-${field.id}-linebreak-tip`}
                  >
                    <span aria-hidden="true">i</span>
                    <span className="visually-hidden">Line break tip</span>
                  </button>
                  <span
                    id={`field-${field.id}-linebreak-tip`}
                    role="tooltip"
                    className="info-tooltip-text"
                  >
                    Press Enter to force a line break at that spot. Otherwise the text wraps automatically to fit.
                  </span>
                </span>
              )}
            </div>
            <textarea
              id={`field-${field.id}`}
              value={value || ''}
              onChange={(e) => handleFieldChange(field.id, e.target.value)}
              placeholder={field.placeholder}
              maxLength={field.maxLength}
              rows={field.rows || 2}
            />
            {field.helperText && <small className="helper-text">{field.helperText}</small>}
          </div>
        )

      case FIELD_TYPES.SELECT:
        return (
          <div key={field.id} className="control-group">
            <label htmlFor={`field-${field.id}`}>{field.label}</label>
            {field.helperText && <small className="helper-text" style={{ marginBottom: 'var(--spacing-xs)' }}>{field.helperText}</small>}
            <select
              id={`field-${field.id}`}
              value={value || field.defaultValue}
              onChange={(e) => {
                handleFieldChange(field.id, e.target.value)
                // Handle mutual exclusivity for image layout
                if (field.id === 'imageLayout' && e.target.value !== 'none') {
                  handleFieldChange('logos', [])
                } else if (field.id === 'imageLayout' && e.target.value === 'none') {
                  handleFieldChange('layoutImage', null)
                }
              }}
            >
              {field.options.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
        )

      case FIELD_TYPES.IMAGE:
        return (
          <ImageField
            key={field.id}
            label={field.label}
            value={value}
            onChange={(v) => handleFieldChange(field.id, v)}
            helperText={field.helperText}
          />
        )

      case FIELD_TYPES.IMAGE_ARRAY: {
        const maxItems = field.dynamicMaxItems
          ? parseInt(fieldValues[field.dynamicMaxItems.field], 10) || field.maxItems
          : field.maxItems
        return (
          <ImageArrayField
            key={field.id}
            label={field.label}
            value={value || []}
            onChange={(v) => handleFieldChange(field.id, v)}
            maxItems={maxItems}
            helperText={field.helperText}
          />
        )
      }

      case FIELD_TYPES.LOGO_ARRAY:
        return (
          <LogoArrayField
            key={field.id}
            label={field.label}
            value={value || []}
            onChange={(v) => {
              handleFieldChange(field.id, v)
              // Clear image layout when adding logos
              if (v.length > 0) {
                handleFieldChange('imageLayout', 'none')
                handleFieldChange('layoutImage', null)
              }
            }}
            maxItems={field.maxItems}
            availableLogos={discoveredLogos}
            helperText={field.helperText}
            showToast={showToast}
          />
        )

      default:
        return null
    }
  }

  return (
    <div className={`container${renderMode ? ' render-mode' : ''}`}>
      <nav aria-label="Skip links">
        <a className="skip-link" href="#thumbnail-controls">Skip to controls</a>
        <a className="skip-link" href="#thumbnail-preview">Skip to preview</a>
      </nav>

      <header className="header">
        <h1>Thumbnail Generator</h1>
        <p className="subtitle">Create consistent thumbnails for blogs and shows</p>
      </header>

      <main className="editor">
        <section id="thumbnail-controls" className="controls" aria-label="Thumbnail settings">
          {/* Template Selection - at the top */}
          <TemplateSelector
            selectedTemplateId={selectedTemplateId}
            onTemplateChange={handleTemplateChangeWithBackgrounds}
          />

          <hr style={{ margin: 'var(--spacing-md) 0', border: 'none', borderTop: '1px solid var(--color-border)' }} />

          {/* Background Selection */}
          {!selectedTemplate?.usesFixedBackground && (
            <BackgroundField
              backgrounds={backgrounds}
              value={selectedBackground}
              variant={variant}
              showToast={showToast}
              onChange={(background) => {
                if (!background) return
                setSelectedBackground(background)
                setVariant(background.variant)
                // Prefill the (still editable) Standup Name for known backgrounds
                if (!background.isUploaded && selectedTemplateId === 'dotnet-community-standup') {
                  const standupName = STANDUP_NAME_BY_BACKGROUND[background.id]
                  if (standupName) handleFieldChange('pillLine1', standupName)
                }
              }}
            />
          )}

          {/* Variant Selection - only show for templates that use it */}
          {(selectedTemplateId === 'dotnet-blog' || selectedTemplateId === 'microsoft-developer-blog') && (
            <div className="control-group">
              <label htmlFor="variant-select">Text Variant</label>
              <select
                id="variant-select"
                value={variant}
                onChange={(e) => setVariant(e.target.value)}
              >
                <option value="dark">Light text (for dark backgrounds)</option>
                <option value="light">Dark text (for light backgrounds)</option>
              </select>
            </div>
          )}

          <hr style={{ margin: 'var(--spacing-md) 0', border: 'none', borderTop: '1px solid var(--color-border)' }} />

          {/* Template-specific fields */}
          {selectedTemplate?.fields.map(field => renderField(field))}

          <hr style={{ margin: 'var(--spacing-md) 0', border: 'none', borderTop: '1px solid var(--color-border)' }} />

          {/* Resolution Selection */}
          <div className="control-group">
            <label htmlFor="resolution-select">Export Resolution</label>
            <select
              id="resolution-select"
              value={resolution}
              onChange={(e) => setResolution(e.target.value)}
            >
              <option value="1200x630">1200 × 630 (Social/OG)</option>
              <option value="1920x1080">1920 × 1080 (HD)</option>
              <option value="1280x720">1280 × 720 (720p)</option>
            </select>
          </div>

          {/* Export Format */}
          <div className="control-group">
            <label htmlFor="format-select">Export Format</label>
            <select
              id="format-select"
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value)}
            >
              <option value="jpg">JPG</option>
              <option value="png">PNG</option>
              <option value="webp">WEBP</option>
              <option value="svg">SVG</option>
            </select>
          </div>

          {/* Export Buttons */}
          <div className="export-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={exportFormat === 'svg' ? exportSvg : handleExportRaster}
            >
              Export as {(exportFormat || 'jpg').toUpperCase()}
            </button>
            <button type="button" className="btn btn-secondary" onClick={exportSvg}>
              Export as SVG
            </button>
            <button type="button" className="btn btn-secondary" onClick={exportPptx}>
              Export as PPTX
            </button>
          </div>
        </section>

        {/* Preview Section */}
        <section id="thumbnail-preview" className="preview-section" aria-label="Thumbnail preview">
          <h2 className="visually-hidden">Preview</h2>
          <div className="preview-container">
            <TemplateRenderer
              key={selectedTemplateId}
              templateId={selectedTemplateId}
              values={fieldValues}
              selectedBackground={selectedBackground}
              variant={variant}
              resolution={resolution}
              onGenerateSvg={setGenerateSvg}
              onTemplateReadiness={setTemplateReadiness}
            />
          </div>
          {renderMode && renderResult && (
            <p className="render-result">
              <a
                id="thumbnail-generator-download"
                href={renderResult.imageUrl}
                download={renderResult.filename}
              >
                Download {renderResult.filename}
              </a>
            </p>
          )}
          <div className="preview-actions">
            <button type="button" className="btn btn-clipboard" onClick={copyToClipboard} title="Copy to clipboard">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="5" y="5" width="9" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
                <path d="M3 10V2.5A1.5 1.5 0 0 1 4.5 1H10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              Copy to clipboard
            </button>
            <button type="button" className="btn btn-clipboard" onClick={handleCopyLink} title="Copy a shareable link with the current settings">
              🔗 Copy link
            </button>
          </div>

          <aside className="preview-help" aria-label="Instructions">
            <h3 className="preview-help-title">Quick tips</h3>
            <ul className="preview-help-list">
              <li>Select a layout template from the dropdown.</li>
              <li>Choose a background and fill in the template fields.</li>
              <li>Choose an export resolution and format, then export.</li>
            </ul>

            <p className="preview-help-links">
              <a
                className="github-link"
                href="https://github.com/jongalloway/thumbnail-generator"
                target="_blank"
                rel="noreferrer"
              >
                <svg className="github-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
                </svg>
                <span className="github-label">More info / file an issue</span>
              </a>
            </p>
          </aside>
        </section>
      </main>

      <footer className="footer">
        <p>
          Thumbnail Generator •{' '}
          <a
            className="github-link"
            href="https://github.com/jongalloway/thumbnail-generator"
            target="_blank"
            rel="noreferrer"
          >
            <svg className="github-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
            <span className="github-label">GitHub</span>
          </a>
        </p>
        <ThemeSelector />
      </footer>

      {/* Toast Notification */}
      {toast && (
        <div className={`toast ${toast.type}`} role="alert">
          {toast.message}
        </div>
      )}
    </div>
  )
}

export default App
