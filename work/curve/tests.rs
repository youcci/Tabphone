#[cfg(test)]
mod tests{
    use super::*;
    use fp::{Ctx,H,S,Rounding::TieEven};

    fn geometry(weights:[f32;2],inset:f32)->Shape{
        Shape{extent:[32.,32.],offset:16.,inset,scale:1./16.,radius:1./32.,weights,step:0.25}
    }
    fn origin(x:f32,y:f32)->u64{u64::from(x.to_bits()) | u64::from(y.to_bits())<<32}

    #[test]
    fn matches_arm_distance_and_normals(){
        // FNV-1a of all four bytes per pixel from the original ARM64
        // loop on synthetic spans, including the weight-dependent branch.
        let mut cache=Cache::default();
        for (shape,want) in [
          (geometry([0.,0.],16.),0xef30a559d45d9034u64),
          (geometry([1.,1.],7.),0x30b306d657fe3c96),
          (geometry([0.5,1.],10.),0xf86f95e1594a8157)
        ] {
          for hit in [false,true]{
            let mut out=[0;1024];
            let end=cache.render(shape,origin(-31.25,28.125),&mut out);
            assert_eq!(end,Some((origin(32.75,28.125),hit)));
            let digest=out.iter().fold(0xcbf29ce484222325u64,|h,&v|(h^u64::from(v)).wrapping_mul(0x100000001b3));
            assert_eq!(digest,want);
          }
        }
    }

    #[test]
    fn rejected_rows_do_not_replace_a_verified_result(){
        let mut cache=Cache::default();
        let mut pixels=[0;256];
        let shape=geometry([0.,0.],16.);
        let xy=origin(-1.,1.);
        assert_eq!(cache.render(shape,xy,&mut pixels),Some((origin(15.,1.),false)));
        let good=pixels;
        assert!(cache.render(shape,origin(-1.,0.),&mut pixels).is_none());
        assert!(cache.render(shape,origin(f32::NAN,0.),&mut pixels).is_none());
        assert!(cache.render(shape,origin(1024.,32.),&mut pixels).is_none());
        assert_eq!(cache.render(shape,xy,&mut pixels),Some((origin(15.,1.),true)));
        assert_eq!(pixels,good);
        assert_eq!(cache.render(shape,xy,&mut pixels[..128]),Some((origin(7.,1.),false)));
    }

    #[test]
    fn half_boundaries_follow_arm_rounding(){
       let mut ctx=Ctx::new(0);
       let wide=|x|f32::from_bits(fp::convert(H,S,x,TieEven,&mut Ctx::new(0))as u32);
       for h in 0..0x7bff {
           let midpoint=(wide(h)+wide(h+1))*0.5;
           for x in [midpoint.next_down(),midpoint,midpoint.next_up()]{
              let want=wide(fp::convert(S,H,x.to_bits().into(),TieEven,&mut ctx));
              assert_eq!(half(x).to_bits(),want.to_bits());
              assert_eq!(half(-x).to_bits(),(-want).to_bits());
           }
       }
    }

    #[test]
    fn gradient_normalization_matches_arm_estimate_and_steps(){
      let mut seed=0x9b1491u32;
      for _ in 0..10000{
        seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let x=f32::from_bits((seed&0x7fffff)|((64+(seed>>24)%110)<<23));
        let input=u64::from(x.to_bits());
        let mut ctx=Ctx::new(0);
        let mut y=fp::rsqrt_estimate(S,input,&mut ctx);
        for _ in 0..2{
            let sq=fp::mul(S,y,y,&mut ctx);
            let f=fp::step_fused(S,input,sq,true,&mut ctx);
            y=fp::mul(S,y,f,&mut ctx);
        }
        assert_eq!(inverse_length(x).unwrap().to_bits(),y as u32);
      }
    }
}
