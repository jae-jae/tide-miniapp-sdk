// Run by system-fetch.mjs with `osascript -l JavaScript`, which every Mac has: sends one request with NSURLSession.
// In: one JSON on stdin, { url, method, headers, body: base64 | null }. Out: one line { status, headers }, then the bytes of the body.
// Ends with 0 if all of it came, otherwise with the reason on stderr.
/* global $, ObjC */
ObjC.import('Foundation');
ObjC.import('CFNetwork');
ObjC.import('stdlib');

const out = $.NSFileHandle.fileHandleWithStandardOutput;
const write = (to, text) => to.writeData($(text).dataUsingEncoding($.NSUTF8StringEncoding));
let isAnswered = false;

function answer(response) {
  if (isAnswered) return;
  isAnswered = true;
  write(out, `${JSON.stringify({ status: Number(response.statusCode), headers: ObjC.deepUnwrap(response.allHeaderFields) })}\n`);
}

function end(problem) {
  if (problem) write($.NSFileHandle.fileHandleWithStandardError, problem);
  $.exit(problem ? 1 : 0);
}

ObjC.registerSubclass({
  name: 'TideOneRequest',
  protocols: ['NSURLSessionDataDelegate'],
  methods: {
    // The redirect itself is the answer. The handler is never called, so the system cannot follow it.
    'URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:': {
      implementation: (session, task, response) => {
        answer(response);
        end();
      },
    },
    'URLSession:dataTask:didReceiveData:': {
      implementation: (session, task, data) => {
        answer(task.response);
        out.writeData(data);
      },
    },
    'URLSession:task:didCompleteWithError:': {
      implementation: (session, task, error) => {
        if (error && !error.isNil()) end(ObjC.unwrap(error.localizedDescription) || 'The request failed.');
        answer(task.response);
        end();
      },
    },
  },
});

function run() {
  const input = $.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding);
  const asked = JSON.parse(ObjC.unwrap(input));

  const settings = $.NSURLSessionConfiguration.ephemeralSessionConfiguration;
  settings.HTTPCookieStorage = $();
  settings.HTTPShouldSetCookies = false;
  settings.URLCache = $();
  settings.URLCredentialStorage = $();
  // Longer than any timeout of tide.fetch: the caller ends this process in time. Without the caller it ends by itself.
  settings.timeoutIntervalForRequest = 130;
  settings.timeoutIntervalForResource = 130;

  const address = $.NSURL.URLWithString($(asked.url));
  if (address.isNil()) end('macOS cannot read the address.');
  const request = $.NSMutableURLRequest.requestWithURL(address);
  request.HTTPMethod = asked.method;
  request.HTTPShouldHandleCookies = false;
  for (const name of Object.keys(asked.headers)) request.setValueForHTTPHeaderField($(asked.headers[name]), $(name));
  if (asked.body !== null) request.HTTPBody = $.NSData.alloc.initWithBase64EncodedStringOptions($(asked.body), 0);

  const session = $.NSURLSession.sessionWithConfigurationDelegateDelegateQueue(settings, $.TideOneRequest.alloc.init, $.NSOperationQueue.mainQueue);
  session.dataTaskWithRequest(request).resume;
  while (true) $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(1));
}
