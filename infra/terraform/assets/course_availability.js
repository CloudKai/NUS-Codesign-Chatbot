// Shared CloudFront viewer-request function. Singapore opens at 08:00, which
// is 00:00 UTC, and closes at 02:00 the next day, which is 18:00 UTC.
function handler(event) {
    var request = event.request;
    if (new Date().getUTCHours() < 18) return request;

    var headers = { 'cache-control': { value: 'no-store' } };
    if (request.uri.indexOf('/api/') === 0 || request.method !== 'GET') {
        headers['content-type'] = { value: 'application/json; charset=utf-8' };
        return {
            statusCode: 503,
            statusDescription: 'Service Unavailable',
            headers: headers,
            body: { encoding: 'text', data: JSON.stringify({ detail: 'The chatbot is available daily from 8am to 2am Singapore time. Please return after 8am.' }) }
        };
    }

    headers['content-type'] = { value: 'text/html; charset=utf-8' };
    return {
        statusCode: 200,
        headers: headers,
        body: { encoding: 'text', data: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Co-design Chatbot · Opening hours</title><style>body{margin:0;background:#181d26;color:#f4f6fc;font:16px system-ui,sans-serif;display:grid;min-height:100vh;place-items:center}main{max-width:32rem;padding:32px}h1{font-size:28px;line-height:1.2}p{line-height:1.6;color:#bbc4d3}</style></head><body><main><h1>See you at 8am</h1><p>The Co-design Chatbot is available daily from 8am to 2am Singapore time. Your saved chats and project work will be here when the service opens.</p></main></body></html>' }
    };
}
