const TOPIC_TEMPLATES = new Set([
    'dotnet-community-standup',
    'azure-developers-live',
    'azure-developers-on-demand',
])

const CLI_ONLY_ARGUMENTS = new Set([
    'base-url',
    'format',
    'template',
    'title',
    'topic',
    'subtitle',
    'pill',
    'background',
    'logos',
    'resolution',
    'output',
    'timeout',
])

export function buildHostedRenderUrl(args, baseUrl) {
    const format = (args.format || 'png').toLowerCase()
    const template = args.template || 'dotnet-blog'
    const url = new URL(baseUrl)
    url.searchParams.set('render', '1')
    url.searchParams.set('template', template)
    url.searchParams.set('format', format)

    if (args.title) {
        url.searchParams.set(TOPIC_TEMPLATES.has(template) ? 'topic' : 'title', args.title)
    }
    if (args.topic) url.searchParams.set('topic', args.topic)

    for (const name of ['subtitle', 'pill', 'background', 'logos', 'resolution']) {
        if (args[name]) url.searchParams.set(name, args[name])
    }

    for (const [name, value] of Object.entries(args)) {
        if (!CLI_ONLY_ARGUMENTS.has(name) && value) {
            url.searchParams.set(name, value)
        }
    }

    return url
}
