import os, http.server,pathlib,re
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  if not re.fullmatch('/[a-z0-9-]+.html',self.path):
   self.send_error(404);return
  data=pathlib.Path('perf',self.path[1:]).read_bytes()
  self.send_response(200)
  self.send_header('Content-Type','text/html; charset=utf-8')
  self.send_header('Cache-Control','no-store')
  self.send_header('Cross-Origin-Opener-Policy','same-origin')
  self.send_header('Cross-Origin-Embedder-Policy','require-corp')
  self.send_header('Content-Length',str(len(data)))
  self.end_headers();self.wfile.write(data)
server=http.server.HTTPServer(('127.0.0.1',0),Handler)
pathlib.Path("perf/endpoint").write_text("http://127.0.0.1:%s"%server.server_port)
server.serve_forever()
