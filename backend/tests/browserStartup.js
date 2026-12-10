module.exports = server => new Promise((resolve,reject) => {
  if(server.listening) return resolve();
  const cleanup=()=>{clearTimeout(timer);server.off('listening',ready);server.off('error',failed);};
  const ready=()=>{cleanup();resolve();};
  const failed=error=>{cleanup();reject(error);};
  const timer=setTimeout(()=>failed(Error('Server startup deadline exceeded (30 seconds).')),30000);
  server.once('listening',ready);server.once('error',failed);
});
