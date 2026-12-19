import { describe, expect, it } from 'vitest'
import { buildHostedRenderUrl } from '../../scripts/hosted-render-url.mjs'

describe('buildHostedRenderUrl', () => {
    it('maps title to topic for topic templates', () => {
        const url = buildHostedRenderUrl({
            template: 'azure-developers-live',
            title: 'Workflow automation',
        }, 'https://example.com/')

        expect(url.searchParams.get('topic')).toBe('Workflow automation')
        expect(url.searchParams.has('title')).toBe(false)
    })

    it('lets an explicit topic override the title', () => {
        const url = buildHostedRenderUrl({
            template: 'dotnet-community-standup',
            title: 'Default topic',
            topic: 'Explicit topic',
        }, 'https://example.com/')

        expect(url.searchParams.get('topic')).toBe('Explicit topic')
    })

    it('preserves title fields for title-based templates and arbitrary fields', () => {
        const url = buildHostedRenderUrl({
            template: 'dotnet-blog',
            title: 'Blog title',
            customField: 'Custom value',
        }, 'https://example.com/')

        expect(url.searchParams.get('title')).toBe('Blog title')
        expect(url.searchParams.get('customField')).toBe('Custom value')
        expect(url.searchParams.has('background')).toBe(false)
    })
})
