#include <sys/sysctl.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <errno.h>
#include <unistd.h>
#include <stdio.h>
#include <string.h>
__attribute__((constructor)) static void check_net(void) {
    char name[] = "moschee-stage-v1.test";
    struct in_addr ips[8]={0};
    size_t size=sizeof ips;
    int err=sysctlbyname("net.idroid.resolve4", ips, &size,name,strlen(name));
    fprintf(stderr,"net probe: DNS rc %d err %d size %zu address %s\n", err,errno,size,inet_ntoa(ips[0]));
    struct sockaddr_in addr={.sin_len=sizeof(addr),.sin_family=AF_INET,.sin_port=htons(80),.sin_addr=ips[0]};
    if (!size || !ips[0].s_addr) inet_aton("198.51.100.1",&addr.sin_addr);
    int fd=socket(AF_INET, SOCK_STREAM,0);
    struct timeval tv={8,0};
    setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&tv,sizeof(tv));
    setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&tv,sizeof(tv));
    if(connect(fd,(struct sockaddr *)&addr,sizeof(addr))){
      fprintf(stderr,"net probe: failed to connect %d\n",errno);
    }else{
      const char req[]="GET /api/public/organizations?v=2 HTTP/1.1\r\nHost: moschee-stage-v1.test\r\nConnection: close\r\n\r\n";
      ssize_t n=write(fd,req,sizeof(req)-1);
      char buf[64]={0};
      ssize_t got=read(fd,buf,sizeof(buf));
      fprintf(stderr,"net probe: sent %ld read %ld err %d %.12s\n",(long)n,(long)got,errno,buf);
    }
    close(fd);
}
